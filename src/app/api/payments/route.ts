import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { roundTo2 } from '@/lib/gst-utils'
import { createBalancedJournalEntry } from '@/lib/je-balance'

// =====================================================================
// v6.28.0: Payments → General Ledger auto-posting + Creditor/Purchase linkage
// =====================================================================
// Previously, creating a payment did NOTHING except insert a row in the
// Payment table. It did not:
//   - Post a Journal Entry (Dr Accounts Payable / Cr Cash/Bank)
//   - Reduce Creditor.currentBalance
//   - Increase Purchase.amountPaid
//   - Flip Purchase.paymentStatus to PAID when fully paid
//
// This meant the dashboard "Payables" card stayed at the original invoice
// value forever, even after the supplier was paid. The GL also had no
// record of the payment, so Trial Balance drifted from reality.
//
// Now every payment CREATE posts a JE and links back to the creditor/purchase:
//
//   CREATE:  Dr Accounts Payable (20100)        amount
//            Cr Cash (10100) OR Bank (10200)    amount   (based on paymentMode)
//
//            + Reduce Creditor.currentBalance for partyName by amount
//            + If invoiceRef matches a purchase, increase Purchase.amountPaid
//              and flip paymentStatus to PAID if fully paid
//
//   UPDATE:  Reverse original JE + post new JE with new amounts
//
//   DELETE:  Reverse original JE
// =====================================================================

function paymentModeToCreditAccountCode(paymentMode: string | undefined): string {
  const m = (paymentMode || '').toUpperCase()
  if (m === 'BANK' || m === 'CHEQUE' || m === 'NEFT' || m === 'RTGS' || m === 'UPI') return '10200'
  return '10100' // Cash
}

async function ensureAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
  let acc = await tx.account.findFirst({ where: { accountCode: code, tenantId } })
  if (!acc) {
    acc = await tx.account.create({ data: { accountCode: code, name, type, tenantId, isActive: true } })
  } else if (acc.type !== type || !acc.isActive) {
    // Never post accounting entries to a misclassified or inactive ledger.
    // Match the guarded account lookup used by receipt posting.
    throw new Error('PAYMENT_ACCOUNT_CONFIGURATION_INVALID')
  }
  return acc
}

async function postPaymentJE(
  tx: any,
  tenantId: string,
  userId: string | null,
  payment: any,
  amount: number,
  paymentMode: string | undefined,
  paymentDate: Date,
  reversal = false,
) {
  const creditAccCode = paymentModeToCreditAccountCode(paymentMode)
  const creditAccount = await ensureAccount(tx, tenantId, creditAccCode, creditAccCode === '10100' ? 'Cash' : 'Bank Account', 'Asset')
  const apAccount = await ensureAccount(tx, tenantId, '20100', 'Accounts Payable', 'Liability')

  const ref = `${reversal ? 'REVERSAL-' : ''}PMT/${payment.id.slice(0, 8)}`

  if (!reversal) {
    await createBalancedJournalEntry(tx, {
      data: {
        entryDate: paymentDate,
        reference: ref,
        description: `Payment to ${payment.partyName}${payment.invoiceRef ? ` for ${payment.invoiceRef}` : ''}`,
        sourceType: 'PAYMENT',
        sourceId: payment.id,
        isPosted: true,
        tenantId,
        createdBy: userId,
        lines: {
          create: [
            { accountId: apAccount.id, debit: amount, credit: 0, description: `Against payable to ${payment.partyName}` },
            { accountId: creditAccount.id, debit: 0, credit: amount, description: `Paid via ${paymentMode || 'CASH'}` },
          ],
        },
      },
    })
  } else {
    await createBalancedJournalEntry(tx, {
      data: {
        entryDate: new Date(),
        reference: ref,
        description: `Reversal of payment to ${payment.partyName}`,
        sourceType: 'MANUAL',
        isPosted: true,
        tenantId,
        createdBy: userId,
        lines: {
          create: [
            { accountId: apAccount.id, debit: 0, credit: amount, description: `Reversal: Against payable to ${payment.partyName}` },
            { accountId: creditAccount.id, debit: amount, credit: 0, description: `Reversal: Paid via ${paymentMode || 'CASH'}` },
          ],
        },
      },
    })
  }
}

async function reverseOriginalPaymentJE(tx: any, tenantId: string, userId: string | null, paymentId: string) {
  // A payment should have exactly one active auto-posted journal entry.
  // Legacy duplicates are ambiguous; never guess which entry is still active.
  const originalJEs = await tx.journalEntry.findMany({
    where: { sourceType: 'PAYMENT', sourceId: paymentId, tenantId },
    include: { lines: true },
    orderBy: { createdAt: 'asc' },
  })

  if (originalJEs.length > 1) {
    throw new Error('PAYMENT_JOURNAL_AMBIGUOUS')
  }

  const originalJE = originalJEs[0]
  if (!originalJE) return

  // Claim the active entry before writing its reversal. This prevents
  // concurrent edits/deletes from reversing the same payment twice.
  const claimed = await tx.journalEntry.updateMany({
    where: { id: originalJE.id, sourceType: 'PAYMENT', sourceId: paymentId, tenantId },
    data: { sourceType: 'PAYMENT_REVERSED' },
  })
  if (claimed.count !== 1) {
    throw new Error('PAYMENT_JOURNAL_ALREADY_REVERSED')
  }

  await createBalancedJournalEntry(tx, {
    data: {
      entryDate: new Date(),
      reference: `REVERSAL-${originalJE.reference || paymentId.slice(0, 8)}`,
      description: `Reversal of payment (edited or deleted)`,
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

async function applyPaymentToCreditorAndPurchase(
  tx: any,
  tenantId: string,
  partyName: string,
  amount: number,
  invoiceRef: string | null | undefined,
  isReversal = false,
) {
  // Resolve and validate an explicit invoice allocation before changing either
  // supplier subledger. A supplied invoice reference must never silently fall
  // through to an unallocated payment.
  let matchedPurchase: any = null
  if (invoiceRef) {
    const invoiceMatches = await tx.purchase.findMany({
      where: { invoiceNumber: invoiceRef, tenantId, isDeleted: false },
      select: { id: true, partyName: true, amountPaid: true, totalAmount: true, version: true },
    })
    const normalizedParty = partyName.trim().toLowerCase()
    const matchingPurchases = invoiceMatches.filter(
      (purchase: any) => purchase.partyName.trim().toLowerCase() === normalizedParty
    )
    if (matchingPurchases.length > 1) {
      throw new Error('PAYMENT_PURCHASE_AMBIGUOUS: invoice reference matches multiple purchases for this supplier')
    }
    if (matchingPurchases.length === 0 && invoiceMatches.length > 0) {
      throw new Error('PAYMENT_PURCHASE_PARTY_MISMATCH: invoice reference belongs to a different supplier')
    }
    matchedPurchase = matchingPurchases[0] ?? null
    if (!matchedPurchase) throw new Error('PAYMENT_PURCHASE_NOT_FOUND')
    if (!isReversal) {
      const outstanding = roundTo2(matchedPurchase.totalAmount - (matchedPurchase.amountPaid || 0))
      if (outstanding < -0.009 || amount > outstanding + 0.009) {
        throw new Error('PAYMENT_EXCEEDS_PURCHASE_OUTSTANDING')
      }
    }
  }

  // Update Creditor. Do not clamp at zero: an overpayment is not a valid
  // reduction of Accounts Payable. This workflow has no supplier-advance
  // allocation model, so reject the excess instead of hiding it in the
  // creditor balance or posting it as an ordinary payable settlement.
  const creditor = await tx.creditor.findFirst({ where: { name: partyName, tenantId, isDeleted: false } })
  if (creditor) {
    if (!isReversal && amount > roundTo2(creditor.currentBalance) + 0.009) {
      throw new Error('PAYMENT_EXCEEDS_CREDITOR_BALANCE')
    }
    const delta = isReversal ? amount : -amount
    const nextBalance = roundTo2(creditor.currentBalance + delta)
    if (nextBalance < -0.009) throw new Error('PAYMENT_EXCEEDS_CREDITOR_BALANCE')
    const creditorWrite = await tx.creditor.updateMany({
      where: { id: creditor.id, tenantId, isDeleted: false, version: creditor.version },
      data: { currentBalance: Math.max(0, nextBalance), version: { increment: 1 } },
    })
    if (creditorWrite.count !== 1) throw new Error('PAYMENT_LEDGER_CONFLICT: creditor changed during payment')
  }

  // Update Party
  const party = await tx.party.findFirst({ where: { name: partyName, tenantId, isDeleted: false } })
  if (party) {
    const delta = isReversal ? amount : -amount
    const nextBalance = roundTo2(party.currentBalance + delta)
    const partyWrite = await tx.party.updateMany({
      where: { id: party.id, tenantId, isDeleted: false, currentBalance: party.currentBalance },
      data: { currentBalance: nextBalance },
    })
    if (partyWrite.count !== 1) throw new Error('PAYMENT_LEDGER_CONFLICT: party changed during payment')
  }

  // Update only the invoice resolved above; reverse operations resolve the
  // same invoice from persisted payment data and must restore its prior balance.
  if (invoiceRef) {
    const purchase = matchedPurchase
    if (!purchase) throw new Error('PAYMENT_PURCHASE_NOT_FOUND')
    const delta = isReversal ? -amount : amount
    const newAmountPaid = roundTo2((purchase.amountPaid || 0) + delta)
    if (newAmountPaid < -0.009 || newAmountPaid > purchase.totalAmount + 0.009) {
      throw new Error('PAYMENT_PURCHASE_ALLOCATION_CONFLICT')
    }
    const normalizedAmountPaid = Math.max(0, newAmountPaid)
    const newStatus = normalizedAmountPaid >= purchase.totalAmount - 0.009 ? 'PAID' : (normalizedAmountPaid > 0 ? 'PARTIAL' : 'UNPAID')
    const purchaseWrite = await tx.purchase.updateMany({
      where: { id: purchase.id, tenantId, isDeleted: false, version: purchase.version },
      data: { amountPaid: normalizedAmountPaid, paymentStatus: newStatus, version: { increment: 1 } },
    })
    if (purchaseWrite.count !== 1) throw new Error('PAYMENT_PURCHASE_CONFLICT: linked purchase changed during payment')
  }
}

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
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid payment data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.date === undefined || data.partyName === undefined || data.amount === undefined) {
        return NextResponse.json({ error: 'date, partyName, and amount are required' }, { status: 400 })
      }
      if (data.amount !== undefined) { data.amount = Number(data.amount); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      data.partyName = String(data.partyName).trim()

      // v6.28.0: Wrap payment create + JE + creditor/purchase update in a transaction
      const payment = await db.$transaction(async (tx) => {
        const created = await tx.payment.create({ data: { date: data.date, partyName: data.partyName, amount: data.amount, paymentMode: data.paymentMode, reference: data.reference, purpose: data.purpose, invoiceRef: data.invoiceRef, notes: data.notes, tenantId: access.tenantId } })
        await postPaymentJE(tx, access.tenantId, access.userId, created, created.amount, created.paymentMode, created.date, false)
        await applyPaymentToCreditorAndPurchase(tx, access.tenantId, created.partyName, created.amount, created.invoiceRef, false)
        return created
      })
      return NextResponse.json({ payment })
    }

    if (action === 'update') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, data: rawData } = body
      if (typeof id !== 'string' || !id.trim()) return NextResponse.json({ error: 'Valid record ID required' }, { status: 400 })
      const allowedFields = ['date', 'partyName', 'amount', 'paymentMode', 'reference', 'purpose', 'invoiceRef', 'notes']
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Invalid payment data' }, { status: 400 })
      const data: Record<string, any> = Object.fromEntries(allowedFields.filter(field => rawData[field] !== undefined).map(field => [field, rawData[field]]))
      if (data.amount !== undefined) { data.amount = Number(data.amount); if (!Number.isFinite(data.amount) || data.amount <= 0) return NextResponse.json({ error: 'Amount must be a positive number' }, { status: 400 }) }
      if (data.date !== undefined) { data.date = new Date(data.date); if (Number.isNaN(data.date.getTime())) return NextResponse.json({ error: 'Invalid date' }, { status: 400 }) }
      if (data.partyName !== undefined && !String(data.partyName).trim()) return NextResponse.json({ error: 'partyName is required' }, { status: 400 })
      if (data.partyName !== undefined) data.partyName = String(data.partyName).trim()

      const existing = await db.payment.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
      if (!existing) {
        return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
      }

      const payment = await db.$transaction(async (tx) => {
        const updateResult = await tx.payment.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { ...data, version: { increment: 1 } },
        })
        if (updateResult.count !== 1) throw new Error('PAYMENT_NOT_FOUND')
        const updated = await tx.payment.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
        if (!updated) throw new Error('PAYMENT_NOT_FOUND')
        await reverseOriginalPaymentJE(tx, access.tenantId, access.userId, id)
        await applyPaymentToCreditorAndPurchase(tx, access.tenantId, existing.partyName, existing.amount, existing.invoiceRef, true)
        await postPaymentJE(tx, access.tenantId, access.userId, updated, updated.amount, updated.paymentMode, updated.date, false)
        await applyPaymentToCreditorAndPurchase(tx, access.tenantId, updated.partyName, updated.amount, updated.invoiceRef, false)
        return updated
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ payment })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      const existing = await db.payment.findFirst({ where: { id, tenantId: access.tenantId } })
      if (!existing) {
        return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
      }

      await db.$transaction(async (tx) => {
        await reverseOriginalPaymentJE(tx, access.tenantId, access.userId, id)
        await applyPaymentToCreditorAndPurchase(tx, access.tenantId, existing.partyName, existing.amount, existing.invoiceRef, true)
        const deleted = await tx.payment.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false, version: existing.version },
          data: { isDeleted: true, deletedAt: new Date(), version: { increment: 1 } },
        })
        if (deleted.count !== 1) throw new Error('PAYMENT_CONFLICT: payment changed during deletion')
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
      const payments = await db.payment.findMany({ where, orderBy: { date: 'desc' } })
      const totalPayments = payments.reduce((sum, p) => sum + p.amount, 0)
      return NextResponse.json({ payments, totalPayments })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('Payments error:', error)
    if (error?.message === 'PAYMENT_NOT_FOUND') {
      return NextResponse.json({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' }, { status: 404 })
    }
    if (error?.message === 'PAYMENT_ACCOUNT_CONFIGURATION_INVALID') {
      return NextResponse.json({ error: 'A required cash, bank, or payable account is inactive or has an invalid account type. Correct the chart of accounts before retrying.', code: 'PAYMENT_ACCOUNT_CONFIGURATION_INVALID' }, { status: 409 })
    }
    if (error?.message === 'PAYMENT_JOURNAL_AMBIGUOUS') {
      return NextResponse.json({ error: 'This payment has multiple legacy journal entries and needs manual reconciliation before it can be edited or archived.', code: 'PAYMENT_JOURNAL_AMBIGUOUS' }, { status: 409 })
    }
    if (error?.message === 'PAYMENT_JOURNAL_ALREADY_REVERSED') {
      return NextResponse.json({ error: 'This payment journal was already reversed by another operation. Refresh and retry.', code: 'PAYMENT_JOURNAL_CONFLICT' }, { status: 409 })
    }
    if (typeof error?.message === 'string' && /^(PAYMENT_LEDGER_CONFLICT|PAYMENT_PURCHASE_CONFLICT|PAYMENT_CONFLICT):/.test(error.message)) {
      return NextResponse.json({ error: 'Payment or linked balances changed concurrently. Refresh and retry.', code: 'PAYMENT_CONCURRENCY_CONFLICT' }, { status: 409 })
    }
    if (error?.message === 'PAYMENT_EXCEEDS_PURCHASE_OUTSTANDING' || error?.message === 'PAYMENT_EXCEEDS_CREDITOR_BALANCE') {
      return NextResponse.json({ error: 'Payment exceeds the supplier amount currently outstanding. Reduce the payment or reconcile the supplier balance first.', code: 'PAYMENT_EXCEEDS_OUTSTANDING' }, { status: 422 })
    }
    if (error?.message === 'PAYMENT_PURCHASE_NOT_FOUND') {
      return NextResponse.json({ error: 'The referenced supplier invoice was not found. Verify the invoice reference before recording this payment.', code: 'PAYMENT_PURCHASE_NOT_FOUND' }, { status: 404 })
    }
    if (error?.message === 'PAYMENT_PURCHASE_ALLOCATION_CONFLICT') {
      return NextResponse.json({ error: 'The linked purchase payment allocation is inconsistent. Reconcile the purchase before retrying.', code: 'PAYMENT_PURCHASE_ALLOCATION_CONFLICT' }, { status: 409 })
    }
    if (typeof error?.message === 'string' && /^(PAYMENT_PURCHASE_PARTY_MISMATCH|PAYMENT_PURCHASE_AMBIGUOUS):/.test(error.message)) {
      return NextResponse.json({ error: 'The invoice reference is ambiguous or belongs to a different supplier.', code: 'PAYMENT_INVOICE_PARTY_MISMATCH' }, { status: 400 })
    }
    if (error?.code === 'P2034') {
      return NextResponse.json({ error: 'Payment accounting changed concurrently. Refresh and retry.', code: 'PAYMENT_CONCURRENCY_CONFLICT' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
