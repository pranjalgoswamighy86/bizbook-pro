import { roundTo2 } from './gst-utils'
import { assertJEBalance } from './je-balance'

export type OpeningBalanceLedgerKind = 'DEBTOR' | 'CREDITOR'

const CONTROL_ACCOUNTS = {
  DEBTOR: { code: '10300', name: 'Accounts Receivable', type: 'Asset' },
  CREDITOR: { code: '20100', name: 'Accounts Payable', type: 'Liability' },
} as const

const OPENING_EQUITY = { code: '30400', name: 'Opening Balance Equity', type: 'Equity' } as const

function sourceKey(kind: OpeningBalanceLedgerKind, ledgerId: string) {
  return `${kind}:${ledgerId}`
}

async function ensureAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
  let account = await tx.account.findFirst({ where: { tenantId, accountCode: code } })
  if (!account) {
    account = await tx.account.create({ data: { tenantId, accountCode: code, name, type, isActive: true } })
  } else if (account.type !== type || !account.isActive) {
    throw new Error('OPENING_BALANCE_ACCOUNT_CONFIGURATION_INVALID')
  }
  return account
}

/**
 * Returns the amount already represented in the control account by opening
 * balance journals, including any explicit journal reversals.
 */
export async function getPostedOpeningBalance(
  tx: any,
  tenantId: string,
  kind: OpeningBalanceLedgerKind,
  ledgerId: string,
): Promise<number> {
  const key = sourceKey(kind, ledgerId)
  const entries = await tx.journalEntry.findMany({
    where: { tenantId, sourceType: 'OPENING_BALANCE', sourceId: key, isPosted: true },
    include: { lines: { include: { account: { select: { accountCode: true } } } } },
  })
  if (entries.length === 0) return 0

  const reversals = await tx.journalEntry.findMany({
    where: { tenantId, sourceType: 'MANUAL', sourceId: { in: entries.map((entry: any) => entry.id) }, isPosted: true },
    include: { lines: { include: { account: { select: { accountCode: true } } } } },
  })
  const controlCode = CONTROL_ACCOUNTS[kind].code
  let balance = 0
  for (const entry of [...entries, ...reversals]) {
    for (const line of entry.lines) {
      if (line.account.accountCode !== controlCode) continue
      balance += kind === 'DEBTOR' ? line.debit - line.credit : line.credit - line.debit
    }
  }
  return roundTo2(balance)
}

/**
 * Posts only the missing difference between the ledger opening balance and
 * the amount already posted. Safe to call repeatedly inside the source write's
 * transaction; retries become a no-op after the first successful commit.
 */
export async function syncOpeningBalanceJournal(
  tx: any,
  tenantId: string,
  userId: string | null,
  kind: OpeningBalanceLedgerKind,
  ledgerId: string,
  partyName: string,
  openingBalance: number,
): Promise<{ changed: boolean; delta: number; entryId?: string }> {
  if (!Number.isFinite(openingBalance)) throw new Error('OPENING_BALANCE_INVALID')
  const target = roundTo2(openingBalance)
  const posted = await getPostedOpeningBalance(tx, tenantId, kind, ledgerId)
  const delta = roundTo2(target - posted)
  if (Math.abs(delta) < 0.01) return { changed: false, delta: 0 }

  const control = CONTROL_ACCOUNTS[kind]
  const [controlAccount, equityAccount] = await Promise.all([
    ensureAccount(tx, tenantId, control.code, control.name, control.type),
    ensureAccount(tx, tenantId, OPENING_EQUITY.code, OPENING_EQUITY.name, OPENING_EQUITY.type),
  ])
  const amount = Math.abs(delta)
  const lines = kind === 'DEBTOR'
    ? delta > 0
      ? [
          { accountId: controlAccount.id, debit: amount, credit: 0, description: `Opening receivable: ${partyName}` },
          { accountId: equityAccount.id, debit: 0, credit: amount, description: `Opening balance offset: ${partyName}` },
        ]
      : [
          { accountId: equityAccount.id, debit: amount, credit: 0, description: `Opening balance offset: ${partyName}` },
          { accountId: controlAccount.id, debit: 0, credit: amount, description: `Opening receivable adjustment: ${partyName}` },
        ]
    : delta > 0
      ? [
          { accountId: equityAccount.id, debit: amount, credit: 0, description: `Opening balance offset: ${partyName}` },
          { accountId: controlAccount.id, debit: 0, credit: amount, description: `Opening payable: ${partyName}` },
        ]
      : [
          { accountId: controlAccount.id, debit: amount, credit: 0, description: `Opening payable adjustment: ${partyName}` },
          { accountId: equityAccount.id, debit: 0, credit: amount, description: `Opening balance offset: ${partyName}` },
        ]

  assertJEBalance(lines, `Opening balance ${kind} ${ledgerId}`)
  const entry = await tx.journalEntry.create({
    data: {
      entryDate: new Date(),
      reference: `OB-${kind}-${ledgerId.slice(0, 8)}`,
      description: `Opening balance ${delta > 0 ? 'increase' : 'decrease'} for ${partyName}`,
      sourceType: 'OPENING_BALANCE',
      sourceId: sourceKey(kind, ledgerId),
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: lines },
    },
  })
  return { changed: true, delta, entryId: entry.id }
}


/** Finds opening-balance amounts that are missing from or out of sync with the GL. */
export async function auditOpeningBalanceJournals(tx: any, tenantId: string) {
  const [debtors, creditors] = await Promise.all([
    tx.debtor.findMany({ where: { tenantId, isDeleted: false }, select: { id: true, name: true, openingBalance: true } }),
    tx.creditor.findMany({ where: { tenantId, isDeleted: false }, select: { id: true, name: true, openingBalance: true } }),
  ])
  const ledgers: Array<{ kind: OpeningBalanceLedgerKind; id: string; name: string; openingBalance: number }> = [
    ...debtors.map((row: any) => ({ kind: 'DEBTOR' as const, id: row.id, name: row.name, openingBalance: row.openingBalance })),
    ...creditors.map((row: any) => ({ kind: 'CREDITOR' as const, id: row.id, name: row.name, openingBalance: row.openingBalance })),
  ]
  const discrepancies: Array<{
    table: string
    id: string
    field: string
    storedValue: number
    computedValue: number
    difference: number
    description: string
  }> = []

  for (let offset = 0; offset < ledgers.length; offset += 20) {
    const batch = ledgers.slice(offset, offset + 20)
    const balances = await Promise.all(batch.map(async ledger => ({
      ledger,
      posted: await getPostedOpeningBalance(tx, tenantId, ledger.kind, ledger.id),
    })))
    for (const { ledger, posted } of balances) {
      const expected = roundTo2(ledger.openingBalance || 0)
      if (Math.abs(posted - expected) > 0.01) {
        discrepancies.push({
          table: 'OpeningBalance',
          id: ledger.id,
          field: ledger.kind,
          storedValue: posted,
          computedValue: expected,
          difference: roundTo2(posted - expected),
          description: `${ledger.kind === 'DEBTOR' ? 'Debtor' : 'Creditor'} "${ledger.name}" opening balance is ${expected}, but its posted GL balance is ${posted}`,
        })
      }
    }
  }

  return discrepancies
}
