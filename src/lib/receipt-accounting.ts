import { roundTo2 } from './gst-utils'
import { assertJEBalance } from './je-balance'


// The legacy amountPaid field and the canonical amountReceived field represent
// the same settled total. Older imports/reconciliation paths can leave them
// different; use the larger recorded value so a receipt never overwrites a
// previously recorded payment or permits an over-allocation.
export function getSaleSettledAmount(sale: { amountReceived?: number | null; amountPaid?: number | null }): number {
  const received = Number(sale.amountReceived ?? 0)
  const paid = Number(sale.amountPaid ?? 0)
  if (!Number.isFinite(received) || !Number.isFinite(paid) || received < 0 || paid < 0) {
    throw new Error('RECEIPT_ALLOCATION_CONFLICT')
  }
  return roundTo2(Math.max(received, paid))
}

export function paymentModeToDebitAccountCode(paymentMode: string | undefined): string {
  const m = (paymentMode || '').toUpperCase()
  if (m === 'BANK' || m === 'CHEQUE' || m === 'NEFT' || m === 'RTGS' || m === 'UPI') return '10200'
  return '10100' // Cash
}

export async function ensureAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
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
export async function resolveReceiptSale(
  tx: any, tenantId: string, partyName: string, amount: number, invoiceRef?: string | null,
) {
  const normalizedAmount = roundTo2(Number(amount))
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) throw new Error('RECEIPT_AMOUNT_INVALID')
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
  const outstanding = roundTo2(sale.totalAmount - getSaleSettledAmount(sale))
  if (normalizedAmount > outstanding) throw new Error('RECEIPT_EXCEEDS_OUTSTANDING')
  return sale
}

// Post Dr Cash/Bank and credit either verified Accounts Receivable or
// Customer Advances. Unlinked receipts never reduce the receivable ledger.
export async function postReceiptJE(
  tx: any, tenantId: string, userId: string | null, receipt: any,
  amount: number, paymentMode: string | undefined, receiptDate: Date,
) {
  const normalizedAmount = roundTo2(Number(amount))
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) throw new Error('RECEIPT_AMOUNT_INVALID')
  const debitAccCode = paymentModeToDebitAccountCode(paymentMode)
  const debitAccount = await ensureAccount(tx, tenantId, debitAccCode, debitAccCode === '10100' ? 'Cash' : 'Bank Account', 'Asset')
  const linked = Boolean(String(receipt.invoiceRef || '').trim())
  const creditAccount = linked
    ? await ensureAccount(tx, tenantId, '10300', 'Accounts Receivable', 'Asset')
    : await ensureAccount(tx, tenantId, '20150', 'Advances from Customers', 'Liability')
  if (linked && creditAccount.type !== 'Asset') throw new Error('RECEIPT_ACCOUNT_CONFIGURATION_INVALID')
  if (!linked && creditAccount.type !== 'Liability') throw new Error('RECEIPT_ACCOUNT_CONFIGURATION_INVALID')
  const journalLines = [
    { accountId: debitAccount.id, debit: normalizedAmount, credit: 0, description: `Received via ${paymentMode || 'CASH'}` },
    { accountId: creditAccount.id, debit: 0, credit: normalizedAmount, description: linked ? `Against invoice ${receipt.invoiceRef}` : 'Customer advance liability' },
  ]
  assertJEBalance(journalLines, `Receipt ${receipt.id}`)
  await tx.journalEntry.create({
    data: {
      entryDate: receiptDate,
      reference: `RCT/${receipt.id.slice(0, 8)}`,
      description: linked
        ? `Receipt from ${receipt.partyName} against invoice ${receipt.invoiceRef}`
        : `Unallocated customer advance from ${receipt.partyName}`,
      sourceType: 'RECEIPT', sourceId: receipt.id, isPosted: true,
      tenantId, createdBy: userId,
      lines: { create: journalLines },
    },
  })
}

// Legacy unlinked receipts were historically posted to AR and reduced
// debtor/party balances. Without a stored allocation classification, changing
// those records could silently reclassify old balances. Require reconciliation.
export async function guardLegacyUnlinkedReceiptEdit(tx: any, tenantId: string, receipt: any) {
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
export async function reverseOriginalReceiptJE(tx: any, tenantId: string, userId: string | null, receiptId: string) {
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
  if (originalJE.isPosted !== true || !Array.isArray(originalJE.lines) || originalJE.lines.length < 2) {
    throw new Error('RECEIPT_JOURNAL_INVALID')
  }

  const sourceLines = originalJE.lines.map((line: any) => ({
    accountId: line.accountId,
    debit: line.debit,
    credit: line.credit,
    description: line.description ?? undefined,
  }))
  for (const line of sourceLines) {
    if (!Number.isFinite(line.debit) || !Number.isFinite(line.credit) || line.debit < 0 || line.credit < 0 || (line.debit > 0 && line.credit > 0)) {
      throw new Error('RECEIPT_JOURNAL_INVALID')
    }
  }
  try {
    assertJEBalance(sourceLines, `Receipt reversal source ${receiptId}`)
  } catch {
    throw new Error('RECEIPT_JOURNAL_INVALID')
  }

  const reversalLines = sourceLines.map((line) => ({
    accountId: line.accountId,
    debit: line.credit,
    credit: line.debit,
    description: `Reversal: ${line.description || ''}`,
  }))
  try {
    assertJEBalance(reversalLines, `Receipt reversal ${receiptId}`)
  } catch {
    throw new Error('RECEIPT_JOURNAL_INVALID')
  }

  // Claim the active entry only after validating it; the conditional update
  // prevents concurrent edits/deletes from reversing it twice.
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
      description: 'Reversal of receipt (edited or deleted)',
      sourceType: 'MANUAL',
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: reversalLines },
    },
  })
}

// Apply only verified invoice settlements to invoice and customer receivables.
// Unlinked receipts are liabilities and deliberately do not touch debtor balances.
export async function applyReceiptToDebtorAndSale(
  tx: any, tenantId: string, partyName: string, amount: number,
  invoiceRef: string | null | undefined, isReversal = false,
) {
  const normalizedAmount = roundTo2(Number(amount))
  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) throw new Error('RECEIPT_AMOUNT_INVALID')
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
  const delta = isReversal ? -normalizedAmount : normalizedAmount
  const nextReceived = roundTo2(getSaleSettledAmount(sale) + delta)
  if (nextReceived < 0 || nextReceived > roundTo2(sale.totalAmount)) throw new Error('RECEIPT_ALLOCATION_CONFLICT')
  const next = Math.max(0, nextReceived)
  const status = next >= sale.totalAmount - 0.009 ? 'RECEIVED' : (next > 0 ? 'PARTIAL' : 'PENDING')
  const saleUpdate = await tx.sale.updateMany({
    where: { id: sale.id, tenantId, isDeleted: false, version: sale.version },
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
      where: { id: debtor.id, tenantId, isDeleted: false, version: debtor.version },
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
    const partyUpdate = await tx.party.updateMany({
      where: { id: party.id, tenantId, isDeleted: false },
      data: { currentBalance: { decrement: delta } },
    })
    if (partyUpdate.count !== 1) throw new Error('RECEIPT_ALLOCATION_CONFLICT')
  }
}


// Retry the entire receipt transaction after PostgreSQL serialization aborts.
// Prisma rolls back each failed attempt before the callback is retried. Domain
// validation errors and all non-P2034 failures are deliberately not retried.
export async function runReceiptSerializableTransaction<T>(
  client: { $transaction: (work: (tx: any) => Promise<T>, options: { isolationLevel: 'Serializable' }) => Promise<T> },
  work: (tx: any) => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await client.$transaction(work, { isolationLevel: 'Serializable' })
    } catch (error: any) {
      if (error?.code !== 'P2034' || attempt >= maxAttempts) throw error
      await new Promise(resolve => setTimeout(resolve, 20 * attempt))
    }
  }
}
