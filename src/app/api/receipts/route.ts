import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { roundTo2 } from '@/lib/gst-utils'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { resolveReceiptSale, postReceiptJE, guardLegacyUnlinkedReceiptEdit, reverseOriginalReceiptJE, applyReceiptToDebtorAndSale, runReceiptSerializableTransaction } from '@/lib/receipt-accounting'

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
      const allowedFields = ['date', 'partyName', 'amount', 'paymentMode', 'reference', 'purpose', 'invoiceRef', 'notes']
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid receipt data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.amount !== undefined) { data.amount = roundTo2(Number(data.amount)); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      if (data.partyName !== undefined) data.partyName = String(data.partyName).trim()
      if (data.invoiceRef !== undefined) data.invoiceRef = String(data.invoiceRef || '').trim() || null
      if (!data.date || !data.partyName || !Number.isFinite(data.amount) || data.amount <= 0) {
        return NextResponse.json({ error: 'Date, customer, and a positive receipt amount are required.' }, { status: 400 })
      }

      const receipt = await runReceiptSerializableTransaction(db, async (tx) => {
        await resolveReceiptSale(tx, access.tenantId, data.partyName, data.amount, data.invoiceRef)
        const created = await tx.receipt.create({ data: {
          date: data.date, partyName: String(data.partyName).trim(), amount: data.amount,
          paymentMode: data.paymentMode || 'CASH', reference: data.reference,
          purpose: data.purpose, invoiceRef: String(data.invoiceRef || '').trim() || null,
          notes: data.notes, tenantId: access.tenantId,
        } })
        await postReceiptJE(tx, access.tenantId, access.userId, created, created.amount, created.paymentMode, created.date)
        await applyReceiptToDebtorAndSale(tx, access.tenantId, created.partyName, created.amount, created.invoiceRef, false)
        return created
      })
      return NextResponse.json({ receipt })
    }

    if (action === 'update') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, data: rawData } = body
      if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Valid record ID required' }, { status: 400 })
      const allowedFields = ['date', 'partyName', 'amount', 'paymentMode', 'reference', 'purpose', 'invoiceRef', 'notes']
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid receipt data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.amount !== undefined) { data.amount = roundTo2(Number(data.amount)); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number after rounding to two decimal places' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      if (data.partyName !== undefined) data.partyName = String(data.partyName).trim()
      if (data.invoiceRef !== undefined) data.invoiceRef = String(data.invoiceRef || '').trim() || null

      const receipt = await runReceiptSerializableTransaction(db, async (tx) => {
        const existing = await tx.receipt.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
        if (!existing) throw new Error('RECEIPT_NOT_FOUND')
        await guardLegacyUnlinkedReceiptEdit(tx, access.tenantId, existing)
        await reverseOriginalReceiptJE(tx, access.tenantId, access.userId, id)
        await applyReceiptToDebtorAndSale(tx, access.tenantId, existing.partyName, existing.amount, existing.invoiceRef, true)
        const updateResult = await tx.receipt.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { ...data, version: { increment: 1 } },
        })
        if (updateResult.count !== 1) throw new Error('RECEIPT_NOT_FOUND')
        const updated = await tx.receipt.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
        if (!updated) throw new Error('RECEIPT_NOT_FOUND')
        await resolveReceiptSale(tx, access.tenantId, updated.partyName, updated.amount, updated.invoiceRef)
        await postReceiptJE(tx, access.tenantId, access.userId, updated, updated.amount, updated.paymentMode, updated.date)
        await applyReceiptToDebtorAndSale(tx, access.tenantId, updated.partyName, updated.amount, updated.invoiceRef, false)
        return updated
      })
      return NextResponse.json({ receipt })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Valid record ID required' }, { status: 400 })
      await runReceiptSerializableTransaction(db, async (tx) => {
        const existing = await tx.receipt.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
        if (!existing) throw new Error('RECEIPT_NOT_FOUND')
        await guardLegacyUnlinkedReceiptEdit(tx, access.tenantId, existing)
        await reverseOriginalReceiptJE(tx, access.tenantId, access.userId, id)
        await applyReceiptToDebtorAndSale(tx, access.tenantId, existing.partyName, existing.amount, existing.invoiceRef, true)
        const archived = await tx.receipt.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { isDeleted: true, deletedAt: new Date(), version: { increment: 1 } },
        })
        if (archived.count !== 1) throw new Error('RECEIPT_NOT_FOUND')
      })
      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { startDate, endDate, search } = body
      const where: Record<string, any> = { tenantId: access.tenantId, isDeleted: false }
      if (startDate || endDate) {
        const start = startDate ? new Date(startDate) : undefined
        const end = endDate ? new Date(endDate) : undefined
        if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) {
          return NextResponse.json({ error: 'Invalid receipt date range' }, { status: 400 })
        }
        if (start && end && start > end) {
          return NextResponse.json({ error: 'Receipt start date must be before end date' }, { status: 400 })
        }
        where.date = { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) }
      }
      if (typeof search === 'string' && search.trim()) {
        const query = search.trim()
        where.OR = [
          { partyName: { contains: query } },
          { purpose: { contains: query } },
          { reference: { contains: query } },
        ]
      }
      const page = body.page === undefined ? 1 : Number(body.page)
      const requestedLimit = body.limit === undefined ? 100 : Number(body.limit)
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
        return NextResponse.json({ error: 'Page and limit must be positive whole numbers' }, { status: 400 })
      }
      const limit = Math.min(requestedLimit, 500)
      const skip = (page - 1) * limit
      if (!Number.isSafeInteger(skip)) return NextResponse.json({ error: 'Requested receipt page is out of range' }, { status: 400 })
      const [receipts, totalCount, totals] = await Promise.all([
        db.receipt.findMany({ where, orderBy: { date: 'desc' }, take: limit, skip }),
        db.receipt.count({ where }),
        db.receipt.aggregate({ where, _sum: { amount: true } }),
      ])
      const totalReceipts = Number(totals._sum.amount || 0)
      return NextResponse.json({ receipts, totalReceipts, page, limit, hasMore: skip + receipts.length < totalCount })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('Receipts error:', error)
    if (error?.message === 'RECEIPT_LEGACY_UNLINKED_REQUIRES_RECONCILIATION') return NextResponse.json({ error: 'This historical unlinked receipt was posted to Accounts Receivable by the older accounting workflow. It is preserved and cannot be edited or archived automatically; reconcile its original customer-balance impact first.', code: 'RECEIPT_LEGACY_UNLINKED_REQUIRES_RECONCILIATION' }, { status: 409 })
    if (error?.message === 'RECEIPT_INVOICE_AMBIGUOUS') return NextResponse.json({ error: 'More than one active invoice has this reference in this company. Reconcile the duplicate invoice references before allocating a receipt.', code: 'RECEIPT_INVOICE_AMBIGUOUS' }, { status: 409 })
    if (error?.message === 'RECEIPT_INVOICE_NOT_FOUND') return NextResponse.json({ error: 'The selected invoice was not found in this company.' , code: 'RECEIPT_INVOICE_NOT_FOUND' }, { status: 400 })
    if (error?.message === 'RECEIPT_INVOICE_PARTY_MISMATCH') return NextResponse.json({ error: 'The invoice belongs to a different customer. Select the correct customer or invoice.', code: 'RECEIPT_INVOICE_PARTY_MISMATCH' }, { status: 400 })
    if (error?.message === 'RECEIPT_INVOICE_NOT_CONFIRMED') return NextResponse.json({ error: 'Receipts cannot be allocated to quotations. Confirm the invoice first.', code: 'RECEIPT_INVOICE_NOT_CONFIRMED' }, { status: 400 })
    if (error?.message === 'RECEIPT_AMOUNT_INVALID') return NextResponse.json({ error: 'Receipt amount must be greater than zero after rounding to two decimal places.', code: 'RECEIPT_AMOUNT_INVALID' }, { status: 400 })
    if (error?.message === 'RECEIPT_EXCEEDS_OUTSTANDING') return NextResponse.json({ error: 'Receipt amount exceeds the invoice outstanding balance.', code: 'RECEIPT_EXCEEDS_OUTSTANDING' }, { status: 400 })
    if (error?.message === 'RECEIPT_ALLOCATION_CONFLICT' || error?.code === 'P2034') return NextResponse.json({ error: 'The invoice balance changed during this receipt operation. Reload and try again.', code: 'RECEIPT_ALLOCATION_CONFLICT' }, { status: 409 })
    if (error?.message === 'RECEIPT_ACCOUNT_CONFIGURATION_INVALID') return NextResponse.json({ error: 'The Customer Advances or Accounts Receivable account has an invalid account type. Contact support before posting.', code: 'RECEIPT_ACCOUNT_CONFIGURATION_INVALID' }, { status: 409 })
    if (error?.message === 'RECEIPT_PARTY_LEDGER_AMBIGUOUS') return NextResponse.json({ error: 'Multiple customer ledger records match this invoice party. Reconcile the duplicate customer records before allocating this receipt.', code: 'RECEIPT_PARTY_LEDGER_AMBIGUOUS' }, { status: 409 })
    if (error?.message === 'RECEIPT_INVOICE_ALLOCATION_MISSING') return NextResponse.json({ error: 'The linked invoice allocation could not be verified. No changes were saved.', code: 'RECEIPT_INVOICE_ALLOCATION_MISSING' }, { status: 409 })
    if (error?.message === 'RECEIPT_NOT_FOUND') return NextResponse.json({ error: 'Receipt not found or already changed. Reload and try again.', code: 'RECEIPT_NOT_FOUND' }, { status: 409 })
    if (error?.message === 'RECEIPT_JOURNAL_INVALID') {
      return NextResponse.json({
        error: 'The receipt journal entry is invalid or unbalanced. Editing or deleting is blocked to protect accounting balances; reconcile the entry first.',
        code: 'RECEIPT_JOURNAL_INVALID',
      }, { status: 409 })
    }
    if (error?.message === 'RECEIPT_JOURNAL_AMBIGUOUS') {
      return NextResponse.json({
        error: 'This receipt has multiple unreconciled journal entries. Editing or deleting is blocked to protect accounting balances; please reconcile the receipt first.',
        code: 'RECEIPT_JOURNAL_AMBIGUOUS',
      }, { status: 409 })
    }
    if (error?.message === 'RECEIPT_JOURNAL_ALREADY_REVERSED') {
      return NextResponse.json({
        error: 'This receipt journal entry was already changed by another request. Reload the receipt and try again.',
        code: 'RECEIPT_JOURNAL_CONFLICT',
      }, { status: 409 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
