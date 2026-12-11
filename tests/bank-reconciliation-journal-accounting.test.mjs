import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/bank/route.ts', 'utf8')

test('bank reconciliation requires admin roles for ledger mutations', () => {
  assert.match(route, /requireAuthAndRole\(req, tenantId, createActions\.includes\(action\)/)
  assert.match(route, /\['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
  assert.match(route, /\['JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
})

test('sale deposits post a balanced Bank debit and Accounts Receivable credit', () => {
  assert.match(route, /ensureBankJournalAccount\(tx, tenantId, '10200', 'Bank Account', 'Asset'\)/)
  assert.match(route, /ensureBankJournalAccount\(tx, tenantId, '10300', 'Accounts Receivable', 'Asset'\)/)
  assert.match(route, /debit: amount, credit: 0, description: 'Bank deposit from reconciled sale'/)
  assert.match(route, /debit: 0, credit: amount, description: `Against sale/)
  assert.match(route, /assertJEBalance\(lines, `Bank reconciliation/)
  assert.match(route, /postBankReconciliationJournal\(tx, tenant, access\.userId,[\s\S]*?'sale'\)/)
})

test('purchase withdrawals post a balanced Accounts Payable debit and Bank credit', () => {
  assert.match(route, /ensureBankJournalAccount\(tx, tenantId, '20100', 'Accounts Payable', 'Liability'\)/)
  assert.match(route, /debit: amount, credit: 0, description: `Against purchase/)
  assert.match(route, /debit: 0, credit: amount, description: 'Bank withdrawal for reconciled purchase'/)
  assert.match(route, /postBankReconciliationJournal\(tx, tenant, access\.userId,[\s\S]*?'purchase'\)/)
})

test('unreconcile reverses the exact posted lines in the same transaction', () => {
  assert.match(route, /const reversalLines = originalLines\.map\(\(line: any\) => \(\{[\s\S]*?debit: line\.credit,[\s\S]*?credit: line\.debit/)
  assert.match(route, /sourceType: 'BANK_RECONCILIATION_REVERSAL'/)
  assert.match(route, /sourceType: 'BANK_RECONCILIATION_REVERSED'/)
  assert.match(route, /postBankReconciliationJournal\([\s\S]*?true,[\s\S]*?const unlinked = await tx\.bankTransaction\.updateMany/)
})

test('legacy reconciliations without a journal entry can still be unreconciled', () => {
  assert.match(route, /if \(!original\) return null/)
  assert.match(route, /if \(!journalEntry\) throw new BankApiError\('Bank reconciliation journal entry was not created'/)
})
