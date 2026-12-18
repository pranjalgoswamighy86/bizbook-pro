import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { syncOpeningBalanceJournal } from '@/lib/opening-balance-accounting'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

// Helper: sync Party data to Debtor/Creditor models
async function syncToDebtorCreditor(
  client: any,
  tenantId: string,
  name: string,
  data: { phone?: string | null; email?: string | null; address?: string | null; gstNumber?: string | null },
  type: string,
  openingBalance?: number,
  currentBalanceAdjustment?: number,
  userId: string | null = null
) {
  const syncData = {
    phone: data.phone ?? null,
    email: data.email ?? null,
    address: data.address ?? null,
    gstNumber: data.gstNumber ?? null,
  }

  // If CUSTOMER or BOTH → upsert Debtor
  if (type === 'CUSTOMER' || type === 'BOTH') {
    const existingDebtor = await client.debtor.findFirst({ where: { name, tenantId, isDeleted: false } })
    let debtor = existingDebtor
    if (existingDebtor) {
      const updateData: Record<string, unknown> = { ...syncData }
      if (openingBalance !== undefined) updateData.openingBalance = openingBalance
      const balanceDelta = openingBalance !== undefined
        ? Number(openingBalance) - Number(existingDebtor.openingBalance)
        : currentBalanceAdjustment
      if (balanceDelta !== undefined && balanceDelta !== 0) {
        updateData.currentBalance = existingDebtor.currentBalance + balanceDelta
      }
      debtor = await client.debtor.update({ where: { id: existingDebtor.id, tenantId, isDeleted: false }, data: updateData })
    } else {
      debtor = await client.debtor.create({
        data: {
          name,
          tenantId,
          ...syncData,
          openingBalance: openingBalance ?? 0,
          currentBalance: openingBalance ?? 0,
        },
      })
    }
    await syncOpeningBalanceJournal(client, tenantId, userId, 'DEBTOR', debtor.id, name, debtor.openingBalance, {
      allowUntrackedInitialization: !existingDebtor,
      ...(existingDebtor ? { previousOpeningBalance: Number(existingDebtor.openingBalance) } : {}),
    })
  }

  // If SUPPLIER or BOTH → upsert Creditor
  if (type === 'SUPPLIER' || type === 'BOTH') {
    const existingCreditor = await client.creditor.findFirst({ where: { name, tenantId, isDeleted: false } })
    let creditor = existingCreditor
    if (existingCreditor) {
      const updateData: Record<string, unknown> = { ...syncData }
      if (openingBalance !== undefined) updateData.openingBalance = openingBalance
      const balanceDelta = openingBalance !== undefined
        ? Number(openingBalance) - Number(existingCreditor.openingBalance)
        : currentBalanceAdjustment
      if (balanceDelta !== undefined && balanceDelta !== 0) {
        updateData.currentBalance = existingCreditor.currentBalance + balanceDelta
      }
      creditor = await client.creditor.update({ where: { id: existingCreditor.id, tenantId, isDeleted: false }, data: updateData })
    } else {
      creditor = await client.creditor.create({
        data: {
          name,
          tenantId,
          ...syncData,
          openingBalance: openingBalance ?? 0,
          currentBalance: openingBalance ?? 0,
        },
      })
    }
    await syncOpeningBalanceJournal(client, tenantId, userId, 'CREDITOR', creditor.id, name, creditor.openingBalance, {
      allowUntrackedInitialization: !existingCreditor,
      ...(existingCreditor ? { previousOpeningBalance: Number(existingCreditor.openingBalance) } : {}),
    })
  }
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action } = body

    // ── CREATE ──────────────────────────────────────────────
    if (action === 'create') {
      const { tenantId, data } = body
      const access = await requireAuthAndRole(req, tenantId, Number(data?.openingBalance ?? 0) === 0 ? ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'] : ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          typeof data.name !== 'string' || !data.name.trim()) {
        return NextResponse.json({ error: 'A valid party name is required' }, { status: 400 })
      }

      const openingBalance = data.openingBalance ?? 0
      if (typeof openingBalance !== 'number' || !Number.isFinite(openingBalance)) {
        return NextResponse.json({ error: 'A valid opening balance is required' }, { status: 400 })
      }
      const partyType = data.type ?? 'BOTH'
      if (!['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(partyType)) {
        return NextResponse.json({ error: 'A valid party type is required' }, { status: 400 })
      }

      const partyData = {
        name: data.name.trim(),
        phone: data.phone ?? null,
        email: data.email ?? null,
        address: data.address ?? null,
        gstNumber: data.gstNumber ?? null,
        panNumber: data.panNumber ?? null,
        type: partyType,
        openingBalance,
        currentBalance: openingBalance,
        tenantId: access.tenantId,
      }

      try {
        const party = await db.$transaction(async (tx: any) => {
          const created = await tx.party.create({ data: partyData })
          // Party master and its debtor/creditor sub-ledgers must commit together.
          await syncToDebtorCreditor(
            tx,
            access.tenantId,
            created.name,
            { phone: created.phone, email: created.email, address: created.address, gstNumber: created.gstNumber },
            created.type,
            openingBalance,
            undefined,
            access.userId
          )
          return created
        }, { isolationLevel: 'Serializable' })
        return NextResponse.json({ party })
      } catch (error: unknown) {
        const prismaError = error as { code?: string }
        if (prismaError.code === 'P2002') {
          const existing = await db.party.findFirst({
            where: { name: partyData.name, tenantId: access.tenantId, isDeleted: false },
          })
          if (existing) {
            // A duplicate create is idempotent; also repair a missing legacy
            // debtor/creditor row without changing the existing running balance.
            await db.$transaction(async (tx: any) => {
              await syncToDebtorCreditor(
                tx,
                access.tenantId,
                existing.name,
                { phone: existing.phone, email: existing.email, address: existing.address, gstNumber: existing.gstNumber },
                existing.type,
                existing.openingBalance,
                undefined,
                access.userId
              )
            }, { isolationLevel: 'Serializable' })
            return NextResponse.json({ party: existing })
          }
        }
        if (prismaError.code === 'P2034') {
          return NextResponse.json({ error: 'Party was changed concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
    }

    // ── UPDATE ──────────────────────────────────────────────
    if (action === 'update') {
      const { tenantId, id, data } = body
      const access = await requireAuthAndRole(req, tenantId, Object.prototype.hasOwnProperty.call(data ?? {}, 'openingBalance') || Object.prototype.hasOwnProperty.call(data ?? {}, 'type') ? ['JUNIOR_ADMIN', 'MAIN_ADMIN'] : ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      if (typeof id !== 'string' || !id.trim() || !data || typeof data !== 'object' || Array.isArray(data)) {
        return NextResponse.json({ error: 'Valid party update data is required' }, { status: 400 })
      }

      // Only profile fields are editable. Running balances remain controlled by
      // accounting workflows; opening-balance changes are applied as a delta.
      const mutableFields = ['name', 'phone', 'email', 'address', 'gstNumber', 'panNumber', 'type', 'openingBalance'] as const
      const updateData: Record<string, unknown> = {}
      for (const field of mutableFields) {
        if (Object.prototype.hasOwnProperty.call(data, field)) updateData[field] = data[field]
      }
      if (Object.keys(updateData).length === 0) {
        return NextResponse.json({ error: 'No editable party fields supplied' }, { status: 400 })
      }
      if (Object.prototype.hasOwnProperty.call(updateData, 'name')) {
        if (typeof updateData.name !== 'string' || !updateData.name.trim()) {
          return NextResponse.json({ error: 'A valid party name is required' }, { status: 400 })
        }
        updateData.name = updateData.name.trim()
      }
      if (Object.prototype.hasOwnProperty.call(updateData, 'type') &&
          !['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(String(updateData.type))) {
        return NextResponse.json({ error: 'A valid party type is required' }, { status: 400 })
      }
      if (Object.prototype.hasOwnProperty.call(updateData, 'openingBalance')) {
        if (updateData.openingBalance === null || updateData.openingBalance === '' ||
            !Number.isFinite(Number(updateData.openingBalance))) {
          return NextResponse.json({ error: 'A valid opening balance is required' }, { status: 400 })
        }
        updateData.openingBalance = Number(updateData.openingBalance)
      }

      try {
        const party = await db.$transaction(async (tx: any) => {
          const current = await tx.party.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!current) throw new Error('PARTY_UPDATE_NOT_FOUND')

          const nextName = String(updateData.name ?? current.name)
          const nextType = String(updateData.type ?? current.type)
          if (nextName !== current.name) {
            const duplicateParty = await tx.party.findFirst({
              where: { tenantId: access.tenantId, isDeleted: false, name: nextName, NOT: { id } },
              select: { id: true },
            })
            if (duplicateParty) throw new Error('PARTY_UPDATE_NAME_CONFLICT')

            // Sub-ledgers are historically keyed by tenant + name. Rename the
            // existing rows in place so outstanding balances and legacy
            // references are retained rather than creating empty replacements.
            const [debtorCollision, creditorCollision] = await Promise.all([
              tx.debtor.findFirst({ where: { tenantId: access.tenantId, isDeleted: false, name: nextName }, select: { id: true } }),
              tx.creditor.findFirst({ where: { tenantId: access.tenantId, isDeleted: false, name: nextName }, select: { id: true } }),
            ])
            const [oldDebtors, oldCreditors] = await Promise.all([
              tx.debtor.findMany({ where: { tenantId: access.tenantId, isDeleted: false, name: current.name }, select: { id: true } }),
              tx.creditor.findMany({ where: { tenantId: access.tenantId, isDeleted: false, name: current.name }, select: { id: true } }),
            ])
            if ((debtorCollision && oldDebtors.length === 0) || (creditorCollision && oldCreditors.length === 0)) {
              throw new Error('PARTY_UPDATE_LEDGER_NAME_CONFLICT')
            }
            if (debtorCollision && !oldDebtors.some((row: { id: string }) => row.id === debtorCollision.id)) {
              throw new Error('PARTY_UPDATE_LEDGER_NAME_CONFLICT')
            }
            if (creditorCollision && !oldCreditors.some((row: { id: string }) => row.id === creditorCollision.id)) {
              throw new Error('PARTY_UPDATE_LEDGER_NAME_CONFLICT')
            }
            if (oldDebtors.length) {
              const renamed = await tx.debtor.updateMany({
                where: { tenantId: access.tenantId, isDeleted: false, name: current.name },
                data: { name: nextName },
              })
              if (renamed.count !== oldDebtors.length) throw new Error('PARTY_UPDATE_CONFLICT')
            }
            if (oldCreditors.length) {
              const renamed = await tx.creditor.updateMany({
                where: { tenantId: access.tenantId, isDeleted: false, name: current.name },
                data: { name: nextName },
              })
              if (renamed.count !== oldCreditors.length) throw new Error('PARTY_UPDATE_CONFLICT')
            }
          }

          const partyNames = Array.from(new Set([current.name, nextName]))
          const retiresCustomer = ['CUSTOMER', 'BOTH'].includes(current.type) && !['CUSTOMER', 'BOTH'].includes(nextType)
          const retiresSupplier = ['SUPPLIER', 'BOTH'].includes(current.type) && !['SUPPLIER', 'BOTH'].includes(nextType)

          // A type downgrade must not strand an active sub-ledger. The Party
          // model has one shared opening balance, so any non-zero opening
          // balance makes a downgrade ambiguous and requires manual reclassification.
          if ((retiresCustomer || retiresSupplier) && Number(current.openingBalance) !== 0) {
            throw new Error('PARTY_UPDATE_TYPE_BALANCE_CONFLICT')
          }

          if (retiresCustomer) {
            const debtor = await tx.debtor.findFirst({
              where: { name: nextName, tenantId: access.tenantId, isDeleted: false },
            })
            const sales = await tx.sale.findMany({
              where: { tenantId: access.tenantId, isDeleted: false, partyName: { in: partyNames } },
              select: { totalAmount: true, amountReceived: true, amountPaid: true },
            })
            const hasOpenReceivable = sales.some((sale: { totalAmount: number; amountReceived: number; amountPaid: number }) => {
              const paid = sale.amountReceived || sale.amountPaid || 0
              return Math.abs(Math.round((sale.totalAmount - paid) * 100) / 100) >= 0.01
            })
            if (hasOpenReceivable || (debtor && (Number(debtor.openingBalance) !== 0 || Number(debtor.currentBalance) !== 0))) {
              throw new Error('PARTY_UPDATE_TYPE_BALANCE_CONFLICT')
            }
            if (debtor) {
              const archived = await tx.debtor.updateMany({
                where: { id: debtor.id, tenantId: access.tenantId, isDeleted: false },
                data: { isDeleted: true, deletedAt: new Date() },
              })
              if (archived.count !== 1) throw new Error('PARTY_UPDATE_CONFLICT')
            }
          }

          if (retiresSupplier) {
            const creditor = await tx.creditor.findFirst({
              where: { name: nextName, tenantId: access.tenantId, isDeleted: false },
            })
            const purchases = await tx.purchase.findMany({
              where: { tenantId: access.tenantId, isDeleted: false, partyName: { in: partyNames } },
              select: { totalAmount: true, amountPaid: true },
            })
            const hasOpenPayable = purchases.some((purchase: { totalAmount: number; amountPaid: number }) =>
              Math.abs(Math.round((purchase.totalAmount - purchase.amountPaid) * 100) / 100) >= 0.01
            )
            if (hasOpenPayable || (creditor && (Number(creditor.openingBalance) !== 0 || Number(creditor.currentBalance) !== 0))) {
              throw new Error('PARTY_UPDATE_TYPE_BALANCE_CONFLICT')
            }
            if (creditor) {
              const archived = await tx.creditor.updateMany({
                where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false },
                data: { isDeleted: true, deletedAt: new Date() },
              })
              if (archived.count !== 1) throw new Error('PARTY_UPDATE_CONFLICT')
            }
          }

          const nextOpeningBalance = Object.prototype.hasOwnProperty.call(updateData, 'openingBalance')
            ? Number(updateData.openingBalance)
            : current.openingBalance
          const balanceAdjustment = nextOpeningBalance - current.openingBalance
          const write = await tx.party.updateMany({
            where: { id, tenantId: access.tenantId, isDeleted: false },
            data: {
              ...updateData,
              ...(balanceAdjustment !== 0 ? { currentBalance: { increment: balanceAdjustment } } : {}),
            },
          })
          if (write.count !== 1) throw new Error('PARTY_UPDATE_CONFLICT')

          const updated = await tx.party.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!updated) throw new Error('PARTY_UPDATE_CONFLICT')

          // Synchronize applicable sub-ledgers in the same serializable commit.
          // Existing ledger balances are adjusted only by the opening-balance
          // delta; newly introduced ledger types start from the opening balance.
          await syncToDebtorCreditor(
            tx,
            access.tenantId,
            updated.name,
            { phone: updated.phone, email: updated.email, address: updated.address, gstNumber: updated.gstNumber },
            nextType,
            nextOpeningBalance,
            balanceAdjustment !== 0 ? balanceAdjustment : undefined,
            access.userId
          )
          return updated
        }, { isolationLevel: 'Serializable' })

        return NextResponse.json({ party })
      } catch (error: unknown) {
        const prismaError = error as { code?: string }
        if (error instanceof Error && error.message === 'PARTY_UPDATE_NOT_FOUND') {
          return NextResponse.json({ error: 'Party not found' }, { status: 404 })
        }
        if (error instanceof Error && error.message === 'OPENING_BALANCE_RECONCILIATION_REQUIRED') {
          return NextResponse.json({ error: 'Review and reconcile legacy opening-balance journal entries before changing this balance.', code: error.message }, { status: 409 })
        }
        if (error instanceof Error && error.message === 'PARTY_UPDATE_TYPE_BALANCE_CONFLICT') {
          return NextResponse.json({
            error: 'Settle or reclassify the opening and outstanding balance before changing this party type.',
            code: 'PARTY_TYPE_CHANGE_HAS_BALANCE',
          }, { status: 409 })
        }
        if (error instanceof Error && ['PARTY_UPDATE_NAME_CONFLICT', 'PARTY_UPDATE_LEDGER_NAME_CONFLICT'].includes(error.message)) {
          return NextResponse.json({ error: 'A party or ledger with this name already exists in this company' }, { status: 409 })
        }
        if (prismaError.code === 'P2002' || prismaError.code === 'P2034' ||
            (error instanceof Error && error.message === 'PARTY_UPDATE_CONFLICT')) {
          return NextResponse.json({ error: 'Party or ledger changed concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
    }

    if (action === 'delete') {
      const { tenantId, id } = body
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      // Soft-delete Party and linked sub-ledgers atomically. Each write repeats
      // tenant ownership and active-row predicates to close lookup/write races.
      try {
        await db.$transaction(async (tx: any) => {
          const party = await tx.party.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!party) throw new Error('PARTY_DELETE_NOT_FOUND')

          const deletedAt = new Date()
          if (party.type === 'CUSTOMER' || party.type === 'BOTH') {
            const debtor = await tx.debtor.findFirst({
              where: { name: party.name, tenantId: access.tenantId, isDeleted: false },
            })
            if (debtor) {
              const debtorWrite = await tx.debtor.updateMany({
                where: { id: debtor.id, tenantId: access.tenantId, isDeleted: false },
                data: { isDeleted: true, deletedAt },
              })
              if (debtorWrite.count !== 1) throw new Error('PARTY_DELETE_CONFLICT')
            }
          }

          if (party.type === 'SUPPLIER' || party.type === 'BOTH') {
            const creditor = await tx.creditor.findFirst({
              where: { name: party.name, tenantId: access.tenantId, isDeleted: false },
            })
            if (creditor) {
              const creditorWrite = await tx.creditor.updateMany({
                where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false },
                data: { isDeleted: true, deletedAt },
              })
              if (creditorWrite.count !== 1) throw new Error('PARTY_DELETE_CONFLICT')
            }
          }

          const partyWrite = await tx.party.updateMany({
            where: { id, tenantId: access.tenantId, isDeleted: false },
            data: { isDeleted: true, deletedAt },
          })
          if (partyWrite.count !== 1) throw new Error('PARTY_DELETE_CONFLICT')
        })
      } catch (error: unknown) {
        if (error instanceof Error && error.message === 'PARTY_DELETE_NOT_FOUND') {
          return NextResponse.json({ error: 'Party not found' }, { status: 404 })
        }
        if (error instanceof Error && error.message === 'PARTY_DELETE_CONFLICT') {
          return NextResponse.json({ error: 'Party changed before it could be deleted' }, { status: 409 })
        }
        throw error
      }

      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      const { tenantId, search, type } = body

      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const where: Record<string, unknown> = { tenantId, isDeleted: false }

      if (type) {
        where.type = type
      }

      if (search) {
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { gstNumber: { contains: search, mode: 'insensitive' } },
        ]
      }

      const [parties, total] = await Promise.all([
        db.party.findMany({ where, orderBy: { name: 'asc' } }),
        db.party.count({ where }),
      ])

      return NextResponse.json({ parties, total })
    }

    // ── SEARCH (autocomplete) ───────────────────────────────
    if (action === 'search') {
      const { tenantId, query } = body

      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      if (!query || query.trim().length === 0) {
        return NextResponse.json({ suggestions: [] })
      }

      // v4.104: Search from Party table AND from Sale/Purchase/Debtor/Creditor names
      const [parties, saleParties, purchaseParties, debtors, creditors] = await Promise.all([
        db.party.findMany({
          where: { tenantId, isDeleted: false, name: { contains: query, mode: 'insensitive' } },
          select: { id: true, name: true, phone: true, email: true, address: true, gstNumber: true, type: true },
          orderBy: { name: 'asc' },
          take: 20,
        }),
        db.sale.findMany({
          where: { tenantId, isDeleted: false, partyName: { contains: query, mode: 'insensitive' } },
          select: { partyName: true, partyAddress: true, partyGst: true },
          distinct: ['partyName'],
          take: 10,
        }),
        db.purchase.findMany({
          where: { tenantId, isDeleted: false, partyName: { contains: query, mode: 'insensitive' } },
          select: { partyName: true, partyAddress: true, partyGst: true },
          distinct: ['partyName'],
          take: 10,
        }),
        db.debtor.findMany({
          where: { tenantId, isDeleted: false, name: { contains: query, mode: 'insensitive' } },
          select: { id: true, name: true, phone: true, email: true, address: true, gstNumber: true },
          take: 10,
        }),
        db.creditor.findMany({
          where: { tenantId, isDeleted: false, name: { contains: query, mode: 'insensitive' } },
          select: { id: true, name: true, phone: true, email: true, address: true, gstNumber: true },
          take: 10,
        }),
      ])

      // Merge all results, deduplicate by name
      const seen = new Set<string>()
      const allSuggestions: Array<{ id: string; name: string; phone: string | null; email: string | null; address: string | null; gstNumber: string | null; type: string }> = []

      for (const p of parties) {
        const key = p.name.toLowerCase()
        if (!seen.has(key)) { seen.add(key); allSuggestions.push({ ...p, type: p.type || 'BOTH' }) }
      }
      for (const s of saleParties) {
        const key = s.partyName.toLowerCase()
        if (key !== 'cash' && !seen.has(key)) {
          seen.add(key)
          allSuggestions.push({ id: 'sale_' + s.partyName, name: s.partyName, phone: null, email: null, address: s.partyAddress, gstNumber: s.partyGst, type: 'CUSTOMER' })
        }
      }
      for (const p of purchaseParties) {
        const key = p.partyName.toLowerCase()
        if (key !== 'cash' && !seen.has(key)) {
          seen.add(key)
          allSuggestions.push({ id: 'purchase_' + p.partyName, name: p.partyName, phone: null, email: null, address: p.partyAddress, gstNumber: p.partyGst, type: 'SUPPLIER' })
        }
      }
      for (const d of debtors) {
        const key = d.name.toLowerCase()
        if (!seen.has(key)) { seen.add(key); allSuggestions.push({ ...d, type: 'CUSTOMER' }) }
      }
      for (const c of creditors) {
        const key = c.name.toLowerCase()
        if (!seen.has(key)) { seen.add(key); allSuggestions.push({ ...c, type: 'SUPPLIER' }) }
      }

      return NextResponse.json({ suggestions: allSuggestions.slice(0, 20) })
    }

    // ── GET-OR-CREATE ───────────────────────────────────────
    if (action === 'get-or-create') {
      const { tenantId, name, phone, email, address, gstNumber } = body
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      if (typeof name !== 'string' || !name.trim()) {
        return NextResponse.json({ error: 'A valid party name is required' }, { status: 400 })
      }
      const scopedTenantId = access.tenantId
      const normalizedName = name.trim()

      try {
        const party = await db.$transaction(async (tx: any) => {
          const existing = await tx.party.findFirst({
            where: { name: normalizedName, tenantId: scopedTenantId, isDeleted: false },
          })

          let resolved = existing
          if (existing) {
            const updateFields: Record<string, unknown> = {}
            if (phone && !existing.phone) updateFields.phone = phone
            if (email && !existing.email) updateFields.email = email
            if (address && !existing.address) updateFields.address = address
            if (gstNumber && !existing.gstNumber) updateFields.gstNumber = gstNumber

            if (Object.keys(updateFields).length > 0) {
              const write = await tx.party.updateMany({
                where: { id: existing.id, tenantId: scopedTenantId, isDeleted: false },
                data: updateFields,
              })
              if (write.count !== 1) throw new Error('PARTY_GET_OR_CREATE_CONFLICT')
              resolved = await tx.party.findFirst({
                where: { id: existing.id, tenantId: scopedTenantId, isDeleted: false },
              })
            }
          } else {
            resolved = await tx.party.create({
              data: {
                name: normalizedName,
                phone: phone ?? null,
                email: email ?? null,
                address: address ?? null,
                gstNumber: gstNumber ?? null,
                type: 'BOTH',
                openingBalance: 0,
                currentBalance: 0,
                tenantId: scopedTenantId,
              },
            })
          }

          if (!resolved) throw new Error('PARTY_GET_OR_CREATE_CONFLICT')
          // Keep the master and both applicable sub-ledgers in one commit.
          await syncToDebtorCreditor(
            tx,
            scopedTenantId,
            resolved.name,
            { phone: resolved.phone, email: resolved.email, address: resolved.address, gstNumber: resolved.gstNumber },
            resolved.type,
            resolved.openingBalance,
            undefined,
            access.userId
          )
          return resolved
        }, { isolationLevel: 'Serializable' })

        return NextResponse.json({ party })
      } catch (error: unknown) {
        const prismaError = error as { code?: string }
        if (prismaError.code === 'P2002') {
          const existing = await db.party.findFirst({
            where: { name: normalizedName, tenantId: scopedTenantId, isDeleted: false },
          })
          if (existing) return NextResponse.json({ party: existing })
        }
        if (prismaError.code === 'P2034' || (error instanceof Error && error.message === 'PARTY_GET_OR_CREATE_CONFLICT')) {
          return NextResponse.json({ error: 'Party was changed concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
    }

    // Direct balance writes bypass the general ledger and, for BOTH parties,
    // changed receivable and payable balances together. No client uses this legacy
    // action, so reject it until an offset account and transaction side are supplied.
    if (action === 'update-balance') {
      const { tenantId } = body
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      return NextResponse.json({
        error: 'Direct party balance adjustments are disabled. Record the balance through its sale, purchase, payment, receipt, or opening-balance workflow.',
        code: 'DIRECT_PARTY_BALANCE_ADJUSTMENT_DISABLED',
      }, { status: 410 })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    if (error instanceof Error && error.message === 'OPENING_BALANCE_RECONCILIATION_REQUIRED') {
      return NextResponse.json({ error: 'Review and reconcile legacy opening-balance journal entries before changing this balance.', code: error.message }, { status: 409 })
    }
    console.error('Parties error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
