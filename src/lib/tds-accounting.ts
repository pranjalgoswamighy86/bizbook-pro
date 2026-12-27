import { roundTo2 } from './gst-utils'
import { createBalancedJournalEntry } from './je-balance'

export type TdsInput = {
  date: Date
  partyName: string
  partyPan?: string | null
  section: string
  natureOfPayment?: string | null
  amount: number
  tdsRate: number
  tdsAmount: number
  paymentMode?: string | null
  challanNumber?: string | null
  notes?: string | null
}

export function validateTdsInput(input: TdsInput) {
  if (!(input.date instanceof Date) || Number.isNaN(input.date.getTime())) throw new Error('TDS_INVALID_DATE')
  if (!String(input.partyName || '').trim()) throw new Error('TDS_PARTY_REQUIRED')
  if (!String(input.section || '').trim()) throw new Error('TDS_SECTION_REQUIRED')
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('TDS_INVALID_AMOUNT')
  if (!Number.isFinite(input.tdsRate) || input.tdsRate < 0 || input.tdsRate > 100) throw new Error('TDS_INVALID_RATE')
  if (!Number.isFinite(input.tdsAmount) || input.tdsAmount < 0 || input.tdsAmount > input.amount) throw new Error('TDS_INVALID_DEDUCTION')
  const amount = roundTo2(input.amount)
  const tdsAmount = roundTo2(input.tdsAmount)
  if (amount <= 0 || tdsAmount > amount) throw new Error('TDS_INVALID_AMOUNT')
  if (roundTo2(amount * input.tdsRate / 100) !== tdsAmount) throw new Error('TDS_RATE_AMOUNT_MISMATCH')
  const pan = String(input.partyPan || '').trim().toUpperCase()
  if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) throw new Error('TDS_INVALID_PAN')
  return {
    ...input,
    partyName: String(input.partyName).trim(),
    section: String(input.section).trim().toUpperCase(),
    partyPan: pan || null,
    natureOfPayment: String(input.natureOfPayment || '').trim(),
    amount,
    tdsRate: input.tdsRate,
    tdsAmount,
    paymentMode: String(input.paymentMode || 'BANK').toUpperCase(),
    challanNumber: String(input.challanNumber || '').trim() || null,
    notes: String(input.notes || '').trim() || null,
  }
}

export function tdsCreditAccountCode(paymentMode: string | undefined): string {
  const mode = String(paymentMode || 'BANK').toUpperCase()
  return mode === 'CASH' ? '10100' : '10200'
}

async function ensureTdsAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
  let account = await tx.account.findFirst({ where: { tenantId, accountCode: code } })
  if (!account) {
    account = await tx.account.create({ data: { tenantId, accountCode: code, name, type, isActive: true } })
  } else if (account.type !== type || !account.isActive) {
    throw new Error('TDS_ACCOUNT_CONFIGURATION_INVALID')
  }
  return account
}

// A TDS deduction is a supplier settlement: Dr AP gross, Cr cash/bank net,
// Cr TDS payable. The TDS register row is the durable source document.
export async function postTdsJournal(tx: any, tenantId: string, userId: string | null, record: any) {
  const ap = await ensureTdsAccount(tx, tenantId, '20100', 'Accounts Payable', 'Liability')
  const cashCode = tdsCreditAccountCode(record.paymentMode)
  const cash = await ensureTdsAccount(tx, tenantId, cashCode, cashCode === '10100' ? 'Cash' : 'Bank Account', 'Asset')
  const payable = await ensureTdsAccount(tx, tenantId, '20300', 'TDS Payable', 'Liability')
  const net = roundTo2(record.amount - record.tdsAmount)
  return createBalancedJournalEntry(tx, {
    data: {
      entryDate: record.date,
      reference: `TDS/${record.id.slice(0, 8)}`,
      description: `TDS u/s ${record.section}: ${record.partyName} - ${record.natureOfPayment || 'Payment'}`,
      sourceType: 'TDS',
      sourceId: record.id,
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: [
        { accountId: ap.id, debit: record.amount, credit: 0, description: `Supplier settlement: ${record.partyName}` },
        { accountId: cash.id, debit: 0, credit: net, description: `Net payment via ${record.paymentMode || 'BANK'}` },
        { accountId: payable.id, debit: 0, credit: record.tdsAmount, description: `TDS deducted u/s ${record.section}` },
      ] },
    },
    include: { lines: true },
  })
}

// Claim the source entry before creating its reversal. Repeated or concurrent
// edits/deletes cannot reverse the same journal twice.
export async function reverseOriginalTdsJE(tx: any, tenantId: string, userId: string | null, recordId: string) {
  const entries = await tx.journalEntry.findMany({
    where: { tenantId, sourceType: 'TDS', sourceId: recordId },
    include: { lines: true },
  })
  if (entries.length > 1) throw new Error('TDS_JOURNAL_AMBIGUOUS')
  const original = entries[0]
  if (!original) throw new Error('TDS_JOURNAL_MISSING')
  const claimed = await tx.journalEntry.updateMany({
    where: { id: original.id, tenantId, sourceType: 'TDS', sourceId: recordId },
    data: { sourceType: 'TDS_REVERSED' },
  })
  if (claimed.count !== 1) throw new Error('TDS_JOURNAL_ALREADY_REVERSED')
  await createBalancedJournalEntry(tx, {
    data: {
      entryDate: new Date(),
      reference: `REVERSAL-${original.reference || recordId.slice(0, 8)}`,
      description: 'Reversal of TDS supplier settlement',
      sourceType: 'MANUAL',
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: original.lines.map((line: any) => ({
        accountId: line.accountId,
        debit: line.credit,
        credit: line.debit,
        description: `Reversal: ${line.description || ''}`,
      })) },
    },
  })
}

// Update the same supplier sub-ledgers as the normal payment workflow.
// Ambiguous same-tenant name matches are blocked rather than updated arbitrarily.
export async function applyTdsSupplierSettlement(
  tx: any,
  tenantId: string,
  partyName: string,
  grossAmount: number,
  isReversal = false,
  creditorId?: string | null,
): Promise<string | null> {
  const delta = isReversal ? grossAmount : -grossAmount
  let creditor: any = null
  if (creditorId) {
    // The durable TDS reference wins over mutable supplier display names.
    // Never fall back to a name match if a previously linked creditor vanished.
    creditor = await tx.creditor.findFirst({ where: { id: creditorId, tenantId, isDeleted: false } })
    if (!creditor) throw new Error('TDS_CREDITOR_NOT_FOUND')
  } else {
    const creditors = await tx.creditor.findMany({
      where: { tenantId, isDeleted: false, name: { equals: partyName, mode: 'insensitive' } },
    })
    if (creditors.length > 1) throw new Error('TDS_CREDITOR_AMBIGUOUS')
    creditor = creditors[0] || null
  }
  if (creditor) {
    const next = roundTo2(creditor.currentBalance + delta)
    if (next < -0.009) throw new Error('TDS_CREDITOR_BALANCE_CONFLICT')
    const changed = await tx.creditor.updateMany({
      where: { id: creditor.id, tenantId, isDeleted: false, version: creditor.version },
      data: { currentBalance: Math.max(0, next), version: { increment: 1 } },
    })
    if (changed.count !== 1) throw new Error('TDS_SUBLEDGER_CONFLICT')
  }
  const parties = await tx.party.findMany({
    where: { tenantId, isDeleted: false, type: { in: ['BOTH', 'SUPPLIER'] }, name: { equals: partyName, mode: 'insensitive' } },
  })
  if (parties.length > 1) throw new Error('TDS_PARTY_LEDGER_AMBIGUOUS')
  if (!creditor && !parties[0]) throw new Error('TDS_SUPPLIER_NOT_FOUND')
  if (parties[0]) {
    const party = parties[0]
    const next = roundTo2(party.currentBalance + delta)
    if (next < -0.009) throw new Error('TDS_PARTY_BALANCE_CONFLICT')
    const changed = await tx.party.updateMany({
      where: { id: party.id, tenantId, isDeleted: false, currentBalance: party.currentBalance },
      data: { currentBalance: Math.max(0, next) },
    })
    if (changed.count !== 1) throw new Error('TDS_SUBLEDGER_CONFLICT')
  }
  return creditor?.id ?? null
}

// PostgreSQL can abort Serializable transactions under concurrent ledger activity
// (Prisma P2034). Retry the entire callback only after rollback; never retry
// domain conflicts or partially commit accounting work.
export async function runTdsSerializableTransaction<T>(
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
