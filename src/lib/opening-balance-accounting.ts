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
 * Returns the amounts already represented in control accounts by opening
 * balance journals, including explicit journal reversals. The batch form keeps
 * reconciliation bounded to a few indexed tenant queries instead of one query
 * per party.
 */
export async function getPostedOpeningBalances(
  tx: any,
  tenantId: string,
  ledgers: Array<{ kind: OpeningBalanceLedgerKind; ledgerId: string }>,
): Promise<Map<string, number>> {
  const balances = new Map<string, number>()
  const kindByKey = new Map<string, OpeningBalanceLedgerKind>()
  for (const ledger of ledgers) {
    const key = sourceKey(ledger.kind, ledger.ledgerId)
    balances.set(key, 0)
    kindByKey.set(key, ledger.kind)
  }
  const keys = [...kindByKey.keys()]
  const chunkSize = 500

  for (let offset = 0; offset < keys.length; offset += chunkSize) {
    const keyChunk = keys.slice(offset, offset + chunkSize)
    const entries = await tx.journalEntry.findMany({
      where: { tenantId, sourceType: 'OPENING_BALANCE', sourceId: { in: keyChunk }, isPosted: true },
      include: { lines: { include: { account: { select: { accountCode: true } } } } },
    })
    if (entries.length === 0) continue

    const keyByEntryId = new Map<string, string>(entries.map((entry: any) => [entry.id, entry.sourceId]))
    const reversals = await tx.journalEntry.findMany({
      where: { tenantId, sourceType: 'MANUAL', sourceId: { in: entries.map((entry: any) => entry.id) }, isPosted: true },
      include: { lines: { include: { account: { select: { accountCode: true } } } } },
    })
    for (const entry of entries) {
      const key = entry.sourceId
      const kind = kindByKey.get(key)
      if (!kind) continue
      const controlCode = CONTROL_ACCOUNTS[kind].code
      for (const line of entry.lines) {
        if (line.account.accountCode !== controlCode) continue
        const signed = kind === 'DEBTOR' ? line.debit - line.credit : line.credit - line.debit
        balances.set(key, (balances.get(key) || 0) + signed)
      }
    }
    for (const reversal of reversals) {
      const key = keyByEntryId.get(reversal.sourceId)
      const kind = key ? kindByKey.get(key) : undefined
      if (!key || !kind) continue
      const controlCode = CONTROL_ACCOUNTS[kind].code
      for (const line of reversal.lines) {
        if (line.account.accountCode !== controlCode) continue
        const signed = kind === 'DEBTOR' ? line.debit - line.credit : line.credit - line.debit
        balances.set(key, (balances.get(key) || 0) + signed)
      }
    }
  }

  for (const [key, balance] of balances) balances.set(key, roundTo2(balance))
  return balances
}

export async function getPostedOpeningBalance(
  tx: any,
  tenantId: string,
  kind: OpeningBalanceLedgerKind,
  ledgerId: string,
): Promise<number> {
  const balances = await getPostedOpeningBalances(tx, tenantId, [{ kind, ledgerId }])
  return balances.get(sourceKey(kind, ledgerId)) || 0
}

/**
 * Posts only the missing difference between the ledger opening balance and
 * the amount already posted. New ledgers and reviewed reconciliation can
 * initialize missing history; normal updates fail closed for legacy ledgers
 * that have no source-controlled opening-balance journal yet.
 */
export async function syncOpeningBalanceJournal(
  tx: any,
  tenantId: string,
  userId: string | null,
  kind: OpeningBalanceLedgerKind,
  ledgerId: string,
  partyName: string,
  openingBalance: number,
  options: { allowUntrackedInitialization?: boolean; previousOpeningBalance?: number } = {},
): Promise<{ changed: boolean; delta: number; entryId?: string }> {
  if (!Number.isFinite(openingBalance)) throw new Error('OPENING_BALANCE_INVALID')
  const target = roundTo2(openingBalance)
  if (options.allowUntrackedInitialization === false) {
    const trackedEntries = await tx.journalEntry.findMany({
      where: { tenantId, sourceType: 'OPENING_BALANCE', sourceId: sourceKey(kind, ledgerId), isPosted: true },
      select: { id: true },
      take: 1,
    })
    if (trackedEntries.length === 0) {
      if (options.previousOpeningBalance !== undefined && roundTo2(options.previousOpeningBalance) === target) {
        return { changed: false, delta: 0 }
      }
      throw new Error('OPENING_BALANCE_RECONCILIATION_REQUIRED')
    }
  }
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

  const postedBalances = await getPostedOpeningBalances(tx, tenantId, ledgers.map(ledger => ({
    kind: ledger.kind,
    ledgerId: ledger.id,
  })))
  for (const ledger of ledgers) {
      const posted = postedBalances.get(sourceKey(ledger.kind, ledger.id)) || 0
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

  return discrepancies
}
