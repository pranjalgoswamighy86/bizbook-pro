import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth, requireAuthAndTenant, requireAuthAndRole } from '@/lib/api-helpers'
import { validateTdsInput, postTdsJournal, reverseOriginalTdsJE, applyTdsSupplierSettlement, runTdsSerializableTransaction } from '@/lib/tds-accounting'

function toInput(data: any) {
  const date = new Date(data?.date)
  return validateTdsInput({
    date,
    partyName: String(data?.partyName || ''),
    partyPan: data?.partyPan,
    section: String(data?.section || ''),
    natureOfPayment: data?.natureOfPayment,
    amount: Number(data?.amount),
    tdsRate: Number(data?.tdsRate),
    tdsAmount: Number(data?.tdsAmount),
    paymentMode: data?.paymentMode,
    challanNumber: data?.challanNumber,
    notes: data?.notes,
  })
}

function legacyRecord(je: any) {
  const ap = je.lines.find((line: any) => line.debit > 0 && line.account?.accountCode === '20100')
  const tds = je.lines.find((line: any) => line.credit > 0 && line.account?.accountCode === '20300')
  const match = String(je.description || '').match(/TDS u\/s (\S+): (.+?) -/)
  return {
    id: je.id, date: je.entryDate, partyName: match?.[2] || je.description,
    partyPan: null, section: match?.[1] || 'LEGACY',
    natureOfPayment: '', amount: ap?.debit || 0,
    tdsRate: ap?.debit ? Number(((tds?.credit || 0) / ap.debit * 100).toFixed(2)) : 0,
    tdsAmount: tds?.credit || 0, status: 'DEDUCTED',
    challanNumber: null, notes: je.description, legacy: true,
  }
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body
    const access = action === 'list'
      ? await requireAuthAndTenant(req, tenantId)
      : await requireAuthAndRole(req, tenantId, action === 'delete'
        ? ['JUNIOR_ADMIN', 'MAIN_ADMIN']
        : ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
    if (access instanceof NextResponse) return access

    if (action === 'create') {
      const input = toInput(body.data)
      const record = await runTdsSerializableTransaction(db, async (tx) => {
        const created = await tx.tDSRecord.create({
          data: { ...input, tenantId: access.tenantId, createdBy: access.userId },
        })
        const journal = await postTdsJournal(tx, access.tenantId, access.userId, created)
        const creditorId = await applyTdsSupplierSettlement(tx, access.tenantId, created.partyName, created.amount)
        const saved = await tx.tDSRecord.update({
          where: { id: created.id },
          data: { currentJournalEntryId: journal.id, creditorId },
        })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user?.name || 'Unknown',
            action: 'CREATE',
            entityType: 'TDSRecord',
            entityId: saved.id,
            entityName: saved.partyName,
            changes: JSON.stringify({
              date: saved.date, section: saved.section, amount: saved.amount, tdsRate: saved.tdsRate,
              tdsAmount: saved.tdsAmount, paymentMode: saved.paymentMode,
              journalEntryId: journal.id, creditorId,
            }),
          },
        })
        return saved
      })
      return NextResponse.json({ record, journalEntryPosted: true })
    }

    if (action === 'list') {
      const { startDate, endDate } = body
      const where: any = { tenantId: access.tenantId, isDeleted: false }
      if (startDate && endDate) where.date = { gte: new Date(startDate), lt: new Date(endDate) }
      const records = await db.tDSRecord.findMany({ where, orderBy: { date: 'desc' } })
      // Preserve old journal-only records as read-only history. Never infer or backfill missing metadata.
      const legacyEntries = await db.journalEntry.findMany({
        where: {
          tenantId: access.tenantId, isPosted: true, sourceType: 'TDS',
          sourceId: null,
          ...(startDate && endDate ? { entryDate: { gte: new Date(startDate), lt: new Date(endDate) } } : {}),
        },
        include: { lines: { include: { account: true } } },
        orderBy: { entryDate: 'desc' },
      })
      return NextResponse.json({
        records: [...records.map((record: any) => ({ ...record, legacy: false })), ...legacyEntries.map(legacyRecord)]
          .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      })
    }

    if (action === 'update') {
      if (typeof body.id !== 'string' || !body.id.trim()) {
        return NextResponse.json({ error: 'Valid TDS record ID required' }, { status: 400 })
      }
      const input = toInput(body.data)
      const record = await runTdsSerializableTransaction(db, async (tx) => {
        const existing = await tx.tDSRecord.findFirst({
          where: { id: body.id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!existing) throw new Error('TDS_NOT_FOUND')
        await reverseOriginalTdsJE(tx, access.tenantId, access.userId, existing.id)
        await applyTdsSupplierSettlement(tx, access.tenantId, existing.partyName, existing.amount, true, existing.creditorId)
        const changed = await tx.tDSRecord.updateMany({
          where: { id: existing.id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { ...input, version: { increment: 1 } },
        })
        if (changed.count !== 1) throw new Error('TDS_CONFLICT')
        const updated = await tx.tDSRecord.findFirst({ where: { id: existing.id, tenantId: access.tenantId, isDeleted: false } })
        if (!updated) throw new Error('TDS_NOT_FOUND')
        const journal = await postTdsJournal(tx, access.tenantId, access.userId, updated)
        // Keep the original creditor identity when only the creditor master display
        // name changed; resolve a new supplier only when the TDS party actually changes.
        const sameSupplier = updated.partyName.trim().toLocaleLowerCase() === existing.partyName.trim().toLocaleLowerCase()
        const creditorId = await applyTdsSupplierSettlement(
          tx, access.tenantId, updated.partyName, updated.amount, false,
          sameSupplier ? existing.creditorId : null,
        )
        const saved = await tx.tDSRecord.update({ where: { id: updated.id }, data: { currentJournalEntryId: journal.id, creditorId } })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user?.name || 'Unknown',
            action: 'UPDATE',
            entityType: 'TDSRecord',
            entityId: saved.id,
            entityName: saved.partyName,
            changes: JSON.stringify({
              before: {
                date: existing.date, partyName: existing.partyName, section: existing.section, amount: existing.amount,
                tdsRate: existing.tdsRate, tdsAmount: existing.tdsAmount, paymentMode: existing.paymentMode,
              },
              after: {
                date: saved.date, partyName: saved.partyName, section: saved.section, amount: saved.amount,
                tdsRate: saved.tdsRate, tdsAmount: saved.tdsAmount, paymentMode: saved.paymentMode,
                journalEntryId: journal.id, creditorId,
              },
            }),
          },
        })
        return saved
      })
      return NextResponse.json({ record })
    }

    if (action === 'delete') {
      if (typeof body.id !== 'string' || !body.id.trim()) {
        return NextResponse.json({ error: 'Valid TDS record ID required' }, { status: 400 })
      }
      await runTdsSerializableTransaction(db, async (tx) => {
        const existing = await tx.tDSRecord.findFirst({
          where: { id: body.id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!existing) throw new Error('TDS_NOT_FOUND')
        await reverseOriginalTdsJE(tx, access.tenantId, access.userId, existing.id)
        await applyTdsSupplierSettlement(tx, access.tenantId, existing.partyName, existing.amount, true, existing.creditorId)
        const archived = await tx.tDSRecord.updateMany({
          where: { id: existing.id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { isDeleted: true, deletedAt: new Date(), version: { increment: 1 } },
        })
        if (archived.count !== 1) throw new Error('TDS_CONFLICT')
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user?.name || 'Unknown',
            action: 'DELETE',
            entityType: 'TDSRecord',
            entityId: existing.id,
            entityName: existing.partyName,
            changes: JSON.stringify({
              date: existing.date, section: existing.section, amount: existing.amount, tdsRate: existing.tdsRate,
              tdsAmount: existing.tdsAmount, paymentMode: existing.paymentMode,
              journalEntryId: existing.currentJournalEntryId, creditorId: existing.creditorId,
              isDeleted: true,
            }),
          },
        })
      })
      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    const code = error?.message || ''
    const conflicts = [
      'TDS_NOT_FOUND', 'TDS_CONFLICT', 'TDS_JOURNAL_AMBIGUOUS',
      'TDS_JOURNAL_MISSING', 'TDS_JOURNAL_ALREADY_REVERSED',
      'TDS_CREDITOR_AMBIGUOUS', 'TDS_CREDITOR_NOT_FOUND', 'TDS_PARTY_LEDGER_AMBIGUOUS',
      'TDS_CREDITOR_BALANCE_CONFLICT', 'TDS_PARTY_BALANCE_CONFLICT', 'TDS_SUPPLIER_NOT_FOUND',
      'TDS_SUBLEDGER_CONFLICT', 'TDS_ACCOUNT_CONFIGURATION_INVALID',
    ]
    const validation = [
      'TDS_INVALID_DATE', 'TDS_PARTY_REQUIRED', 'TDS_SECTION_REQUIRED',
      'TDS_INVALID_AMOUNT', 'TDS_INVALID_RATE', 'TDS_INVALID_DEDUCTION',
      'TDS_RATE_AMOUNT_MISMATCH', 'TDS_INVALID_PAN',
    ]
    if (validation.includes(code)) return NextResponse.json({ error: code.replaceAll('_', ' ').toLowerCase(), code }, { status: 400 })
    if (conflicts.includes(code) || error?.code === 'P2034') {
      return NextResponse.json({ error: 'TDS entry could not be changed safely. Reload the register and reconcile any ambiguous supplier ledger or journal history before retrying.', code: code || 'TDS_TRANSACTION_CONFLICT' }, { status: 409 })
    }
    console.error('TDS error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
