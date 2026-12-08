import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

// Helper: sync Party data to Debtor/Creditor models
async function syncToDebtorCreditor(
  tenantId: string,
  name: string,
  data: { phone?: string | null; email?: string | null; address?: string | null; gstNumber?: string | null },
  type: string,
  openingBalance?: number,
  currentBalanceAdjustment?: number
) {
  const syncData = {
    phone: data.phone ?? null,
    email: data.email ?? null,
    address: data.address ?? null,
    gstNumber: data.gstNumber ?? null,
  }

  // If CUSTOMER or BOTH → upsert Debtor
  if (type === 'CUSTOMER' || type === 'BOTH') {
    const existingDebtor = await db.debtor.findFirst({ where: { name, tenantId, isDeleted: false } })
    if (existingDebtor) {
      const updateData: Record<string, unknown> = { ...syncData }
      if (openingBalance !== undefined) {
        updateData.openingBalance = openingBalance
      }
      if (currentBalanceAdjustment !== undefined) {
        updateData.currentBalance = existingDebtor.currentBalance + currentBalanceAdjustment
      }
      await db.debtor.update({ where: { id: existingDebtor.id, tenantId, isDeleted: false }, data: updateData })
    } else {
      await db.debtor.create({
        data: {
          name,
          tenantId,
          ...syncData,
          openingBalance: openingBalance ?? 0,
          currentBalance: openingBalance ?? 0,
        },
      })
    }
  }

  // If SUPPLIER or BOTH → upsert Creditor
  if (type === 'SUPPLIER' || type === 'BOTH') {
    const existingCreditor = await db.creditor.findFirst({ where: { name, tenantId, isDeleted: false } })
    if (existingCreditor) {
      const updateData: Record<string, unknown> = { ...syncData }
      if (openingBalance !== undefined) {
        updateData.openingBalance = openingBalance
      }
      if (currentBalanceAdjustment !== undefined) {
        updateData.currentBalance = existingCreditor.currentBalance + currentBalanceAdjustment
      }
      await db.creditor.update({ where: { id: existingCreditor.id, tenantId, isDeleted: false }, data: updateData })
    } else {
      await db.creditor.create({
        data: {
          name,
          tenantId,
          ...syncData,
          openingBalance: openingBalance ?? 0,
          currentBalance: openingBalance ?? 0,
        },
      })
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action } = body

    // ── CREATE ──────────────────────────────────────────────
    if (action === 'create') {
      const { tenantId, data } = body

      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const openingBalance = data.openingBalance ?? 0

      try {
        const party = await db.party.create({
          data: {
            name: data.name,
            phone: data.phone ?? null,
            email: data.email ?? null,
            address: data.address ?? null,
            gstNumber: data.gstNumber ?? null,
            panNumber: data.panNumber ?? null,
            type: data.type ?? 'BOTH',
            openingBalance,
            currentBalance: openingBalance,
            tenantId,
          },
        })

        // Sync to Debtor/Creditor
        await syncToDebtorCreditor(
          tenantId,
          party.name,
          { phone: party.phone, email: party.email, address: party.address, gstNumber: party.gstNumber },
          party.type,
          openingBalance
        )

        return NextResponse.json({ party })
      } catch (error: unknown) {
        // Handle unique constraint violation (name + tenantId)
        const prismaError = error as { code?: string; meta?: { target?: string[] } }
        if (prismaError.code === 'P2002') {
          // Return existing party if name+tenantId already exists
          const existing = await db.party.findFirst({
            where: { name: data.name, tenantId, isDeleted: false },
          })
          if (existing) {
            return NextResponse.json({ party: existing })
          }
        }
        throw error
      }
    }

    // ── UPDATE ──────────────────────────────────────────────
    if (action === 'update') {
      // v6.30.0: FIX — `tenantId` was not destructured from body in this
      // block (only the create/search/autocomplete blocks destructured it).
      // The variable was block-scoped to the `create` if-block, so here it
      // was undefined → requireAuthAndTenant(req, undefined) → 400 "No
      // business selected" on EVERY party update. Parties could be created
      // but never edited. Caught by tsc --noEmit (TS2304: Cannot find name
      // 'tenantId'); runtime failed safe (requireTenantAccess rejects
      // !tenantId) so this was a functional bug, not a security hole.
      const { tenantId, id, data } = body
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Fetch current party to compute balance adjustment
      // v6.30.3: SECURITY FIX — was findUnique({ where: { id } }) with no
      // tenantId filter → cross-tenant mutation hole. A caller from tenant A
      // could pass tenant B's party id and mutate it (and its linked
      // Debtor/Creditor via syncToDebtorCreditor). Now scopes by tenantId +
      // isDeleted so you can only edit your own tenant's parties.
      const current = await db.party.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!current) {
        return NextResponse.json({ error: 'Party not found' }, { status: 404 })
      }

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return NextResponse.json({ error: 'Valid party update data is required' }, { status: 400 })
      }

      // Only profile fields are editable here. Tenant ownership, soft-delete
      // state, and currentBalance are controlled by server-side workflows.
      const mutableFields = ['name', 'phone', 'email', 'address', 'gstNumber', 'panNumber', 'type', 'openingBalance'] as const
      const updateData: Record<string, unknown> = {}
      for (const field of mutableFields) {
        if (Object.prototype.hasOwnProperty.call(data, field)) {
          updateData[field] = data[field]
        }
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

      // Opening balance changes adjust currentBalance by the difference.
      // Callers cannot submit currentBalance directly.
      if (Object.prototype.hasOwnProperty.call(updateData, 'openingBalance')) {
        if (updateData.openingBalance === null || updateData.openingBalance === '' ||
            !Number.isFinite(Number(updateData.openingBalance))) {
          return NextResponse.json({ error: 'A valid opening balance is required' }, { status: 400 })
        }
        const nextOpeningBalance = Number(updateData.openingBalance)
        updateData.openingBalance = nextOpeningBalance
        if (nextOpeningBalance !== current.openingBalance) {
          updateData.currentBalance = current.currentBalance + (nextOpeningBalance - current.openingBalance)
        }
      }

      // Re-check tenant ownership and active state at the write itself, not
      // only in the earlier read. A concurrent tenant/state change must not
      // turn this into a cross-tenant or soft-deleted-row mutation.
      const partyWrite = await db.party.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: updateData,
      })
      if (partyWrite.count !== 1) {
        return NextResponse.json({ error: 'Party changed before it could be updated' }, { status: 409 })
      }

      const party = await db.party.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!party) {
        return NextResponse.json({ error: 'Party not found' }, { status: 404 })
      }

      // Sync to Debtor/Creditor
      const effectiveType = data.type ?? current.type
      const balanceAdjustment =
        data.openingBalance !== undefined && Number(data.openingBalance) !== current.openingBalance
          ? Number(data.openingBalance) - current.openingBalance
          : undefined

      await syncToDebtorCreditor(
        current.tenantId,
        party.name,
        {
          phone: data.phone ?? party.phone,
          email: data.email ?? party.email,
          address: data.address ?? party.address,
          gstNumber: data.gstNumber ?? party.gstNumber,
        },
        effectiveType,
        data.openingBalance !== undefined ? Number(data.openingBalance) : undefined,
        balanceAdjustment
      )

      return NextResponse.json({ party })
    }

    // ── UPDATE-BALANCE ──────────────────────────────────────
    if (action === 'update-balance') {
      const { tenantId, partyName, amount, direction } = body
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || !['increase', 'decrease'].includes(direction)) {
        return NextResponse.json({ error: 'A valid non-negative amount and direction are required' }, { status: 400 })
      }

      const party = await db.party.findFirst({
        where: { name: partyName, tenantId: access.tenantId, isDeleted: false },
      })

      if (!party) {
        return NextResponse.json({ error: 'Party not found' }, { status: 404 })
      }

      const adjustment = direction === 'increase' ? Math.abs(amount) : -Math.abs(amount)
      const newBalance = party.currentBalance + adjustment

      const updated = await db.party.update({
        where: { id: party.id, tenantId: access.tenantId, isDeleted: false },
        data: { currentBalance: newBalance },
      })

      // Also update linked Debtor/Creditor
      if (party.type === 'CUSTOMER' || party.type === 'BOTH') {
        const debtor = await db.debtor.findFirst({ where: { name: partyName, tenantId: access.tenantId, isDeleted: false } })
        if (debtor) {
          await db.debtor.update({
            where: { id: debtor.id, tenantId: access.tenantId, isDeleted: false },
            data: { currentBalance: debtor.currentBalance + adjustment },
          })
        }
      }

      if (party.type === 'SUPPLIER' || party.type === 'BOTH') {
        const creditor = await db.creditor.findFirst({ where: { name: partyName, tenantId: access.tenantId, isDeleted: false } })
        if (creditor) {
          await db.creditor.update({
            where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false },
            data: { currentBalance: creditor.currentBalance + adjustment },
          })
        }
      }

      return NextResponse.json({ party: updated })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Parties error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
