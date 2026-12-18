import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { syncOpeningBalanceJournal } from '@/lib/opening-balance-accounting'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

// =====================================================================
// v6.28.1: SINGLE SOURCE OF TRUTH for receivables
// =====================================================================
// Previously, the Debtor.currentBalance column was the source of truth
// for the Dashboard and AR tab, while the Sale Register used
// `Sale.totalAmount - Sale.amountReceived`. These two could drift
// whenever a Receipt was created without an invoiceRef, or when a
// Debtor's openingBalance was set manually.
//
// Now the `list` action derives each debtor's currentBalance from the
// Sale table — summing `totalAmount - amountReceived` across all
// non-cash, non-fully-paid sales for that party. This guarantees the
// AR tab and Dashboard always match the Sale Register's "Due" column.
//
// The Debtor.currentBalance column is still kept in the DB for backward
// compatibility, but the `list` action overwrites it with the computed
// value before returning. Manual debtor `create` still sets an opening
// balance (for pre-existing receivables not tied to a sale), which is
// added to the sale-derived balance.
// =====================================================================

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body

    if (action === 'create') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const rawData = body.data
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'A valid debtor object is required' }, { status: 400 })
      }
      const data: Record<string, unknown> = {}
      for (const field of ['name', 'phone', 'email', 'address', 'gstNumber', 'openingBalance']) {
        if (rawData[field] !== undefined) data[field] = rawData[field]
      }
      const name = String(data.name || '').trim()
      const openingBalance = Number(data.openingBalance ?? 0)
      if (!name || !Number.isFinite(openingBalance)) {
        return NextResponse.json({ error: 'A valid name and opening balance are required' }, { status: 400 })
      }
      data.name = name
      data.openingBalance = openingBalance
      if (openingBalance !== 0 && access.role === 'DATA_ENTRY') {
        return NextResponse.json({ error: 'Opening balance changes require an administrator role.' }, { status: 403 })
      }
      const debtor = await db.$transaction(async (tx) => {
        const created = await tx.debtor.create({
          data: { ...data, tenantId: access.tenantId, currentBalance: openingBalance } as any,
        })
        await syncOpeningBalanceJournal(tx, access.tenantId, access.userId, 'DEBTOR', created.id, created.name, created.openingBalance)
        return created
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ debtor })
    }

    if (action === 'update') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, data: rawData } = body
      if (typeof id !== 'string' || !id.trim() || !rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'A valid debtor ID and update object are required' }, { status: 400 })
      }
      const data: Record<string, unknown> = {}
      for (const field of ['name', 'phone', 'email', 'address', 'gstNumber', 'openingBalance']) {
        if (rawData[field] !== undefined) data[field] = rawData[field]
      }
      if (Object.keys(data).length === 0) {
        return NextResponse.json({ error: 'No editable debtor fields were supplied' }, { status: 400 })
      }
      if (data.name !== undefined) {
        data.name = String(data.name).trim()
        if (!data.name) return NextResponse.json({ error: 'Name cannot be empty' }, { status: 400 })
      }
      if (data.openingBalance !== undefined) {
        const openingBalance = Number(data.openingBalance)
        if (!Number.isFinite(openingBalance)) return NextResponse.json({ error: 'Opening balance must be a valid number' }, { status: 400 })
        data.openingBalance = openingBalance
      }
      if (data.openingBalance !== undefined && access.role === 'DATA_ENTRY') {
        const current = await db.debtor.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
          select: { openingBalance: true },
        })
        if (!current) return NextResponse.json({ error: 'Debtor not found' }, { status: 404 })
        if (Number(current.openingBalance) !== Number(data.openingBalance)) {
          return NextResponse.json({ error: 'Opening balance changes require an administrator role.' }, { status: 403 })
        }
        // Do not write back this unchanged value: an administrator may update it
        // after our check, and a stale profile form must not overwrite that edit.
        delete data.openingBalance
      }
      if (Object.keys(data).length === 0) {
        const debtor = await db.debtor.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!debtor) return NextResponse.json({ error: 'Debtor not found' }, { status: 404 })
        return NextResponse.json({ debtor })
      }
      if (data.openingBalance !== undefined) {
        try {
          const debtor = await db.$transaction(async (tx) => {
            const current = await tx.debtor.findFirst({
              where: { id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!current) throw new Error('DEBTOR_NOT_FOUND')
            const openingDelta = Number(data.openingBalance) - Number(current.openingBalance)
            const updateResult = await tx.debtor.updateMany({
              where: { id, tenantId: access.tenantId, isDeleted: false },
              data: {
                ...(data as any),
                ...(openingDelta !== 0 ? { currentBalance: { increment: openingDelta } } : {}),
              },
            })
            if (updateResult.count !== 1) throw new Error('DEBTOR_UPDATE_CONFLICT')
            const updated = await tx.debtor.findFirst({
              where: { id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!updated) throw new Error('DEBTOR_UPDATE_CONFLICT')
            await syncOpeningBalanceJournal(tx, access.tenantId, access.userId, 'DEBTOR', updated.id, updated.name, updated.openingBalance, {
              allowUntrackedInitialization: false,
              previousOpeningBalance: Number(current.openingBalance),
            })
            return updated
          }, { isolationLevel: 'Serializable' })
          return NextResponse.json({ debtor })
        } catch (error: unknown) {
          const prismaError = error as { code?: string }
          if (error instanceof Error && error.message === 'DEBTOR_NOT_FOUND') {
            return NextResponse.json({ error: 'Debtor not found' }, { status: 404 })
          }
          if (error instanceof Error && error.message === 'OPENING_BALANCE_RECONCILIATION_REQUIRED') {
            return NextResponse.json({ error: 'Review and reconcile legacy opening-balance journal entries before changing this balance.', code: error.message }, { status: 409 })
          }
          if ((error instanceof Error && error.message === 'DEBTOR_UPDATE_CONFLICT') || prismaError.code === 'P2034') {
            return NextResponse.json({ error: 'Debtor changed concurrently. Refresh and retry.' }, { status: 409 })
          }
          throw error
        }
      }

      const updateResult = await db.debtor.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: data as any,
      })
      if (updateResult.count !== 1) {
        return NextResponse.json({ error: 'Debtor not found' }, { status: 404 })
      }
      const debtor = await db.debtor.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      return NextResponse.json({ debtor })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) {
        return NextResponse.json({ error: 'A valid debtor ID is required' }, { status: 400 })
      }
      const deleted = await db.debtor.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: new Date() },
      })
      if (deleted.count !== 1) {
        return NextResponse.json({ error: 'Debtor not found' }, { status: 404 })
      }
      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { search } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId, isDeleted: false }
      if (search) {
        where.OR = [
          { name: { contains: search } },
          { phone: { contains: search } },
          { gstNumber: { contains: search } },
        ]
      }
      const debtors = await db.debtor.findMany({ where, orderBy: { name: 'asc' } })

      // v6.28.1: Derive each debtor's currentBalance from the Sale table
      // (single source of truth). This guarantees the AR tab matches the
      // Sale Register's "Due" column exactly. We also fetch all outstanding
      // sales in one query (grouped by partyName) to avoid N+1.
      const outstandingSales = await db.sale.findMany({
        where: {
          tenantId: access.tenantId,
          isDeleted: false,
          paymentStatus: { not: 'RECEIVED' },
        },
        select: { partyName: true, totalAmount: true, amountReceived: true, amountPaid: true },
      })
      // Build a map of partyName → total outstanding receivable
      const receivableByParty: Record<string, number> = {}
      for (const s of outstandingSales) {
        const due = (s.totalAmount || 0) - (s.amountReceived || s.amountPaid || 0)
        if (due > 0) {
          receivableByParty[s.partyName] = (receivableByParty[s.partyName] || 0) + due
        }
      }

      // Overwrite each debtor's currentBalance with the sale-derived value.
      // If a debtor has an openingBalance (manual pre-existing receivable not
      // tied to a sale), add it on top so manually-created opening balances
      // are preserved.
      const debtorsWithComputedBalance = debtors.map(d => {
        const saleDerived = Math.round((receivableByParty[d.name] || 0) * 100) / 100
        const openingAdjustment = d.openingBalance || 0
        return {
          ...d,
          currentBalance: Math.round((saleDerived + openingAdjustment) * 100) / 100,
        }
      })

      const totalReceivable = debtorsWithComputedBalance.reduce((sum, d) => sum + d.currentBalance, 0)
      return NextResponse.json({
        debtors: debtorsWithComputedBalance,
        totalReceivable: Math.round(totalReceivable * 100) / 100,
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Debtors error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
