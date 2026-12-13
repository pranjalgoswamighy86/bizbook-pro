import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  syncOpeningBalanceJournal,
  getPostedOpeningBalance,
  auditOpeningBalanceJournals,
} from '../.test-build/opening-balance-accounting.js'

function makeFakeTx() {
  const accounts = new Map()
  const accountsById = new Map()
  const entries = []
  let nextAccount = 1
  let nextEntry = 1

  const matchesSourceId = (entrySourceId, filter) => {
    if (typeof filter === 'string') return entrySourceId === filter
    if (filter && Array.isArray(filter.in)) return filter.in.includes(entrySourceId)
    return true
  }

  const tx = {
    account: {
      async findFirst({ where }) {
        return accounts.get(`${where.tenantId}:${where.accountCode}`) || null
      },
      async create({ data }) {
        const account = { id: `account-${nextAccount++}`, ...data }
        accounts.set(`${data.tenantId}:${data.accountCode}`, account)
        accountsById.set(account.id, account)
        return account
      },
    },
    journalEntry: {
      async findMany({ where }) {
        return entries
          .filter(entry =>
            entry.tenantId === where.tenantId &&
            (where.sourceType === undefined || entry.sourceType === where.sourceType) &&
            matchesSourceId(entry.sourceId, where.sourceId) &&
            (where.isPosted === undefined || entry.isPosted === where.isPosted)
          )
          .map(entry => ({
            ...entry,
            lines: entry.lines.map(line => ({
              ...line,
              account: accountsById.get(line.accountId),
            })),
          }))
      },
      async create({ data }) {
        const entry = {
          id: `entry-${nextEntry++}`,
          tenantId: data.tenantId,
          sourceType: data.sourceType,
          sourceId: data.sourceId,
          isPosted: data.isPosted,
          lines: data.lines.create.map(line => ({ ...line })),
        }
        entries.push(entry)
        return entry
      },
    },
    debtor: { async findMany() { return [] } },
    creditor: { async findMany() { return [] } },
  }

  return { tx, entries, accountsById }
}

function signedAccountBalance(entries, accountsById, code, nature) {
  let balance = 0
  for (const entry of entries) {
    for (const line of entry.lines) {
      const account = accountsById.get(line.accountId)
      if (account?.accountCode !== code) continue
      balance += nature === 'debit' ? line.debit - line.credit : line.credit - line.debit
    }
  }
  return Math.round(balance * 100) / 100
}

test('debtor opening balances post once and later changes post only the difference', async () => {
  const { tx, entries, accountsById } = makeFakeTx()
  const first = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-1', 'Acme', 100)
  const retry = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-1', 'Acme', 100)
  const changed = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-1', 'Acme', 130)

  assert.equal(first.delta, 100)
  assert.equal(first.changed, true)
  assert.equal(retry.changed, false)
  assert.equal(changed.delta, 30)
  assert.equal(entries.length, 2)
  assert.equal(signedAccountBalance(entries, accountsById, '10300', 'debit'), 130)
  assert.equal(signedAccountBalance(entries, accountsById, '30400', 'credit'), 130)
})

test('creditor opening balance sign changes balance accounts payable correctly', async () => {
  const { tx, entries, accountsById } = makeFakeTx()
  await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'CREDITOR', 'creditor-1', 'Acme', 80)
  const adjustment = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'CREDITOR', 'creditor-1', 'Acme', -20)

  assert.equal(adjustment.delta, -100)
  assert.equal(signedAccountBalance(entries, accountsById, '20100', 'credit'), -20)
  assert.equal(signedAccountBalance(entries, accountsById, '30400', 'debit'), -20)
})

test('reversed opening-balance entries are restored without duplicating the original', async () => {
  const { tx, entries, accountsById } = makeFakeTx()
  const original = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-1', 'Acme', 75)
  const source = entries[0]
  entries.push({
    id: 'reversal-1',
    tenantId: 'tenant-1',
    sourceType: 'MANUAL',
    sourceId: source.id,
    isPosted: true,
    lines: source.lines.map(line => ({ ...line, debit: line.credit, credit: line.debit })),
  })

  assert.equal(await getPostedOpeningBalance(tx, 'tenant-1', 'DEBTOR', 'debtor-1'), 0)
  const restored = await syncOpeningBalanceJournal(tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-1', 'Acme', 75, { allowUntrackedInitialization: false, previousOpeningBalance: 75 })
  assert.equal(original.changed, true)
  assert.equal(restored.delta, 75)
  assert.equal(signedAccountBalance(entries, accountsById, '10300', 'debit'), 75)
})

test('reconciliation flags missing opening-balance journal entries', async () => {
  const { tx } = makeFakeTx()
  tx.debtor.findMany = async () => [{ id: 'debtor-1', name: 'Acme', openingBalance: 125 }]
  const findings = await auditOpeningBalanceJournals(tx, 'tenant-1')
  assert.equal(findings.length, 1)
  assert.equal(findings[0].table, 'OpeningBalance')
  assert.equal(findings[0].field, 'DEBTOR')
  assert.equal(findings[0].computedValue, 125)
})

test('legacy opening balances stay untouched until explicitly reconciled', async () => {
  const { tx, entries } = makeFakeTx()
  entries.push({
    id: 'manual-existing',
    tenantId: 'tenant-1',
    sourceType: 'MANUAL',
    sourceId: null,
    isPosted: true,
    lines: [],
  })

  const unchanged = await syncOpeningBalanceJournal(
    tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-legacy', 'Legacy Customer', 50,
    { allowUntrackedInitialization: false, previousOpeningBalance: 50 },
  )
  assert.equal(unchanged.changed, false)
  assert.equal(entries.length, 1)

  await assert.rejects(
    syncOpeningBalanceJournal(
      tx, 'tenant-1', 'user-1', 'DEBTOR', 'debtor-legacy', 'Legacy Customer', 75,
      { allowUntrackedInitialization: false, previousOpeningBalance: 50 },
    ),
    { message: 'OPENING_BALANCE_RECONCILIATION_REQUIRED' },
  )
  assert.equal(entries.length, 1)
})

test('opening balance APIs and reconciliation route use the shared journal helper', () => {
  for (const path of [
    'src/app/api/debtors/route.ts',
    'src/app/api/creditors/route.ts',
    'src/app/api/parties/route.ts',
  ]) {
    const route = readFileSync(path, 'utf8')
    assert.match(route, /syncOpeningBalanceJournal/)
    if (path !== 'src/app/api/parties/route.ts') {
      assert.match(route, /allowUntrackedInitialization: false/)
    } else {
      assert.match(route, /allowUntrackedInitialization: !existingDebtor/)
      assert.match(route, /allowUntrackedInitialization: !existingCreditor/)
    }
  }
  const reconcile = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  assert.match(reconcile, /auditOpeningBalanceJournals/)
  assert.match(reconcile, /byTable\.OpeningBalance/)
  const journalEntries = readFileSync('src/app/api/journal-entries/route.ts', 'utf8')
  assert.match(journalEntries, /SOURCE_CONTROLLED_OPENING_BALANCE/)
  assert.match(journalEntries, /sourceType !== 'MANUAL'/)
  assert.match(journalEntries, /sourceId\)/)
})
