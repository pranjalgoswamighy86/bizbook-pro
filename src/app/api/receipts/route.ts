import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { roundTo2 } from '@/lib/gst-utils'

// =====================================================================
// v6.28.0: Receipts → General Ledger auto-posting + Debtor/Sale linkage
// =====================================================================
// Previously, creating a receipt did NOTHING except insert a row in the
// Receipt table. It did not:
//   - Post a Journal Entry (Dr Cash/Bank / Cr Accounts Receivable)
//   - Reduce Debtor.currentBalance
//   - Increase Sale.amountReceived / Sale.amountPaid
//   - Flip Sale.paymentStatus to RECEIVED when fully paid
//
// This meant the dashboard "Receivables" card stayed at the original
// invoice value forever, even after the customer paid. The GL also had
// no record of the receipt, so Trial Balance drifted from reality.
//
// Now every receipt CREATE posts a JE and links back to the debtor/sale:
//
//   CREATE:  Dr Cash (10100) OR Bank (10200)   amount   (based on paymentMode)
//            Cr Accounts Receivable (10300)    amount
//
//            + Reduce Debtor.currentBalance for partyName by amount
//            + If invoiceRef matches a sale, increase Sale.amountReceived
//              and flip paymentStatus to RECEIVED if fully paid
//
//   UPDATE:  Reverse original JE + post new JE with new amounts
//
//   DELETE:  Reverse original JE
// =====================================================================

function paymentModeToDebitAccountCode(paymentMode: string | undefined): string {
  const m = (paymentMode || '').toUpperCase()
  if (m === 'BANK' || m === 'CHEQUE' || m === 'NEFT' || m === 'RTGS' || m === 'UPI') return '10200'
  return '10100' // Cash
}

async function ensureAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
  let acc = await tx.account.findFirst({ where: { accountCode: code, tenantId } })
  if (!acc) {
    acc = await tx.account.create({ data: { accountCode: code, name, type, tenantId, isActive: true } })
  } else if (acc.type !== type || !acc.isActive) {
    throw new Error('RECEIPT_ACCOUNT_CONFIGURATION_INVALID')
  }
  return acc
}

// Resolve an invoice-linked receipt inside the transaction. An explicit but
// invalid invoice reference is an error; it must never silently become an advance.
async function resolveReceiptSale(
  tx: any, tenantId: string, partyName: string, amount: number, invoiceRef?: string | null,
) {
  const ref = String(invoiceRef || '').trim()
  if (!ref) return null
  const matchingSales = await tx.sale.findMany({
    where: { invoiceNumber: ref, tenantId, isDeleted: false },
    take: 2,
  })
  if (matchingSales.length > 1) throw new Error('RECEIPT_INVOICE_AMBIGUOUS')
  const sale = matchingSales[0]
  if (!sale) throw new Error('RECEIPT_INVOICE_NOT_FOUND')
  if (String(sale.partyName || '').trim().toLowerCase() !== String(partyName || '').trim().toLowerCase()) {
    throw new Error('RECEIPT_INVOICE_PARTY_MISMATCH')
  }
  if (sale.invoiceStatus === 'QUOTATION') throw new Error('RECEIPT_INVOICE_NOT_CONFIRMED')
  const outstanding = roundTo2(sale.totalAmount - (sale.amountReceived || 0))
  if (amount > outstanding + 0.009) throw new Error('RECEIPT_EXCEEDS_OUTSTANDING')
  return sale
}

// Post Dr Cash/Bank and credit either verified Accounts Receivable or
// Customer Advances. Unlinked receipts never reduce the receivable ledger.
async function postReceiptJE(
  tx: any, tenantId: string, userId: string | null, receipt: any,
  amount: number, paymentMode: string | undefined, receiptDate: Date,
) {
  const debitAccCode = paymentModeToDebitAccountCode(paymentMode)
  const debitAccount = await ensureAccount(tx, tenantId, debitAccCode, debitAccCode === '10100' ? 'Cash' : 'Bank Account', 'Asset')
  const linked = Boolean(String(receipt.invoiceRef || '').trim())
  const creditAccount = linked
    ? await ensureAccount(tx, tenantId, '10300', 'Accounts Receivable', 'Asset')
    : await ensureAccount(tx, tenantId, '20150', 'Advances from Customers', 'Liability')
  if (linked && creditAccount.type !== 'Asset') throw new Error('RECEIPT_ACCOUNT_CONFIGURATION_INVALID')
  if (!linked && creditAccount.type !== 'Liability') throw new Error('RECEIPT_ACCOUNT_CONFIGURATION_INVALID')
  await tx.journalEntry.create({
    data: {
      entryDate: receiptDate,
      reference: `RCT/${receipt.id.slice(0, 8)}`,
      description: linked
        ? `Receipt from ${receipt.partyName} against invoice ${receipt.invoiceRef}`
        : `Unallocated customer advance from ${receipt.partyName}`,
      sourceType: 'RECEIPT', sourceId: receipt.id, isPosted: true,
      tenantId, createdBy: userId,
      lines: { create: [
        { accountId: debitAccount.id, debit: amount, credit: 0, description: `Received via ${paymentMode || 'CASH'}` },
        { accountId: creditAccount.id, debit: 0, credit: amount, description: linked ? `Against invoice ${receipt.invoiceRef}` : 'Customer advance liability' },
      ] },
    },
  })
}

// Legacy unlinked receipts were historically posted to AR and reduced
// debtor/party balances. Without a stored allocation classification, changing
// those records could silently reclassify old balances. Require reconciliation.
async function guardLegacyUnlinkedReceiptEdit(tx: any, tenantId: string, receipt: any) {
  if (String(receipt.invoiceRef || '').trim()) return
  const entries = await tx.journalEntry.findMany({
    where: { sourceType: 'RECEIPT', sourceId: receipt.id, tenantId },
    include: { lines: { include: { account: { select: { accountCode: true } } } } },
  })
  if (entries.length > 1) throw new Error('RECEIPT_JOURNAL_AMBIGUOUS')
  const legacyArCredit = entries[0]?.lines?.some((line: any) => line.credit > 0 && line.account?.accountCode === '10300')
  if (legacyArCredit) throw new Error('RECEIPT_LEGACY_UNLINKED_REQUIRES_RECONCILIATION')
}

// Find and reverse the original auto-posted JE for a receipt.
async function reverseOriginalReceiptJE(tx: any, tenantId: string, userId: string | null, receiptId: string) {
  // A receipt should have exactly one active auto-posted journal entry.
  // Older versions left prior entries marked RECEIPT after reversal, so
  // multiple matches are ambiguous and must be reconciled manually rather
  // than guessing which historical entry is still active.
  const originalJEs = await tx.journalEntry.findMany({
    where: { sourceType: 'RECEIPT', sourceId: receiptId, tenantId },
    include: { lines: true },
    orderBy: { createdAt: 'asc' },
  })

  if (originalJEs.length > 1) {
    throw new Error('RECEIPT_JOURNAL_AMBIGUOUS')
  }

  const originalJE = originalJEs[0]
  if (!originalJE) return

  // Claim the active entry before writing its reversal. The conditional
  // update prevents concurrent edits/deletes from reversing it twice.
  const claimed = await tx.journalEntry.updateMany({
    where: { id: originalJE.id, sourceType: 'RECEIPT', sourceId: receiptId, tenantId },
    data: { sourceType: 'RECEIPT_REVERSED' },
  })
  if (claimed.count !== 1) {
    throw new Error('RECEIPT_JOURNAL_ALREADY_REVERSED')
  }

  await tx.journalEntry.create({
    data: {
      entryDate: new Date(),
      reference: `REVERSAL-${originalJE.reference || receiptId.slice(0, 8)}`,
      description: `Reversal of receipt (edited or deleted)`,
      sourceType: 'MANUAL',
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: {
        create: originalJE.lines.map((l: any) => ({
          accountId: l.accountId,
          debit: l.credit,
          credit: l.debit,
          description: `Reversal: ${l.description || ''}`,
        })),
      },
    },
  })
}

// Apply only verified invoice settlements to invoice and customer receivables.
// Unlinked receipts are liabilities and deliberately do not touch debtor balances.
async function applyReceiptToDebtorAndSale(
  tx: any, tenantId: string, partyName: string, amount: number,
  invoiceRef: string | null | undefined, isReversal = false,
) {
  const ref = String(invoiceRef || '').trim()
  if (!ref) return
  const matchingSales = await tx.sale.findMany({
    where: { invoiceNumber: ref, tenantId, isDeleted: false },
    take: 2,
  })
  if (matchingSales.length > 1) throw new Error('RECEIPT_INVOICE_AMBIGUOUS')
  const sale = matchingSales[0]
  if (!sale || String(sale.partyName || '').trim().toLowerCase() !== String(partyName || '').trim().toLowerCase()) {
    throw new Error('RECEIPT_INVOICE_ALLOCATION_MISSING')
  }
  const delta = isReversal ? -amount : amount
  const nextReceived = roundTo2((sale.amountReceived || 0) + delta)
  if (nextReceived < -0.009 || nextReceived > sale.totalAmount + 0.009) throw new Error('RECEIPT_ALLOCATION_CONFLICT')
  const next = Math.max(0, nextReceived)
  const status = next >= sale.totalAmount - 0.009 ? 'RECEIVED' : (next > 0 ? 'PARTIAL' : 'PENDING')
  const saleUpdate = await tx.sale.updateMany({
    where: { id: sale.id, tenantId, version: sale.version },
    data: { amountReceived: next, amountPaid: next, paymentStatus: status, version: { increment: 1 } },
  })
  if (saleUpdate.count !== 1) throw new Error('RECEIPT_ALLOCATION_CONFLICT')

  // Resolve sub-ledger names case-insensitively, matching the invoice-party
  // comparison above. Multiple matching rows are ambiguous and must not be
  // updated arbitrarily; require reconciliation instead.
  const canonicalPartyName = String(sale.partyName || '').trim()
  const debtors = await tx.debtor.findMany({
    where: { name: { equals: canonicalPartyName, mode: 'insensitive' }, tenantId, isDeleted: false },
  })
  if (debtors.length > 1) throw new Error('RECEIPT_PARTY_LEDGER_AMBIGUOUS')
  const debtor = debtors[0]
  if (debtor) {
    const debtorUpdate = await tx.debtor.updateMany({
      where: { id: debtor.id, tenantId, version: debtor.version },
      data: { currentBalance: roundTo2(debtor.currentBalance - delta), version: { increment: 1 } },
    })
    if (debtorUpdate.count !== 1) throw new Error('RECEIPT_ALLOCATION_CONFLICT')
  }
  const parties = await tx.party.findMany({
    where: { name: { equals: canonicalPartyName, mode: 'insensitive' }, tenantId, isDeleted: false },
  })
  if (parties.length > 1) throw new Error('RECEIPT_PARTY_LEDGER_AMBIGUOUS')
  const party = parties[0]
  if (party) {
    await tx.party.update({ where: { id: party.id }, data: { currentBalance: { decrement: delta } } })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    if (action === 'create') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const rawData = body.data
      const allowedFields = ['date', 'partyName', 'amount', 'paymentMode', 'reference', 'purpose', 'invoiceRef', 'notes']
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid receipt data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.amount !== undefined) { data.amount = Number(data.amount); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      if (data.partyName !== undefined) data.partyName = String(data.partyName).trim()
      if (data.invoiceRef !== undefined) data.invoiceRef = String(data.invoiceRef || '').trim() || null
      if (!data.date || !data.partyName || !Number.isFinite(data.amount) || data.amount <= 0) {
        return NextResponse.json({ error: 'Date, customer, and a positive receipt amount are required.' }, { status: 400 })
      }

      const receipt = await db.$transaction(async (tx) => {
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
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ receipt })
    }

    if (action === 'update') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { id, data: rawData } = body
      if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Valid record ID required' }, { status: 400 })
      const allowedFields = ['date', 'partyName', 'amount', 'paymentMode', 'reference', 'purpose', 'invoiceRef', 'notes']
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid receipt data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.amount !== undefined) { data.amount = Number(data.amount); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      if (data.partyName !== undefined) data.partyName = String(data.partyName).trim()
      if (data.invoiceRef !== undefined) data.invoiceRef = String(data.invoiceRef || '').trim() || null

      const receipt = await db.$transaction(async (tx) => {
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
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ receipt })
    }

    if (action === 'delete') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Valid record ID required' }, { status: 400 })
      await db.$transaction(async (tx) => {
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
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { startDate, endDate, search } = body
      const where: Record<string, unknown> = { tenantId, isDeleted: false }
      if (startDate && endDate) {
        where.date = { gte: new Date(startDate), lt: new Date(endDate) }
      }
      if (search) {
        where.OR = [
          { partyName: { contains: search } },
          { purpose: { contains: search } },
          { reference: { contains: search } },
        ]
      }
      const page = Number(body.page) || 1
      const limit = Math.min(Number(body.limit) || 100, 500)
      const skip = (page - 1) * limit
      const receipts = await db.receipt.findMany({ where, orderBy: { date: 'desc' }, take: limit, skip })
      const totalReceipts = receipts.reduce((sum, r) => sum + r.amount, 0)
      const totalCount = await db.receipt.count({ where })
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
    if (error?.message === 'RECEIPT_EXCEEDS_OUTSTANDING') return NextResponse.json({ error: 'Receipt amount exceeds the invoice outstanding balance.', code: 'RECEIPT_EXCEEDS_OUTSTANDING' }, { status: 400 })
    if (error?.message === 'RECEIPT_ALLOCATION_CONFLICT' || error?.code === 'P2034') return NextResponse.json({ error: 'The invoice balance changed during this receipt operation. Reload and try again.', code: 'RECEIPT_ALLOCATION_CONFLICT' }, { status: 409 })
    if (error?.message === 'RECEIPT_ACCOUNT_CONFIGURATION_INVALID') return NextResponse.json({ error: 'The Customer Advances or Accounts Receivable account has an invalid account type. Contact support before posting.', code: 'RECEIPT_ACCOUNT_CONFIGURATION_INVALID' }, { status: 409 })
    if (error?.message === 'RECEIPT_PARTY_LEDGER_AMBIGUOUS') return NextResponse.json({ error: 'Multiple customer ledger records match this invoice party. Reconcile the duplicate customer records before allocating this receipt.', code: 'RECEIPT_PARTY_LEDGER_AMBIGUOUS' }, { status: 409 })
    if (error?.message === 'RECEIPT_INVOICE_ALLOCATION_MISSING') return NextResponse.json({ error: 'The linked invoice allocation could not be verified. No changes were saved.', code: 'RECEIPT_INVOICE_ALLOCATION_MISSING' }, { status: 409 })
    if (error?.message === 'RECEIPT_NOT_FOUND') return NextResponse.json({ error: 'Receipt not found or already changed. Reload and try again.', code: 'RECEIPT_NOT_FOUND' }, { status: 409 })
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
