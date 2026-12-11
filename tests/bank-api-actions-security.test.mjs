import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('bank statement API implements every action used by the screen', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  for (const action of ['list', 'list-uploads', 'create', 'update', 'delete', 'match-transactions', 'reconcile', 'unreconcile']) {
    assert.ok(route.includes(`action === '${action}'`), `missing bank API action: ${action}`)
  }
})

test('bank CRUD actions authenticate and scope reads and writes to the resolved tenant', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(route, /bankTransaction\.findMany\(\{\s*where,[\s\S]*?orderBy/)
  assert.match(route, /bankTransaction\.findFirst\(\{ where: \{ id, tenantId: tenant, isDeleted: false \} \}\)/)
  assert.match(route, /where: \{ id, tenantId: tenant, isDeleted: false, isReconciled: false, version: existing\.version \}/)
  assert.match(route, /bankStatementUpload\.findMany\(\{\s*where: \{ tenantId: tenant, isDeleted: false \}/)
})

test('bank reconciliation allows partial settlement and protects against concurrent double posting', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /transaction\.deposit > outstanding \+ 0\.01/)
  assert.match(route, /transaction\.withdrawal > outstanding \+ 0\.01/)
  assert.doesNotMatch(route, /already linked to another bank transaction/)
  assert.match(route, /isReconciled: false, version: transaction\.version/)
  assert.match(route, /version: sale\.version, amountReceived: sale\.amountReceived, amountPaid: sale\.amountPaid/)
  assert.match(route, /version: purchase\.version, amountPaid: purchase\.amountPaid/)
  assert.match(route, /Linked sale is missing or archived/)
  assert.match(route, /Linked purchase is missing or archived/)
})

test('bank reconciliation rejects missing or duplicate party ledgers and insufficient balances', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /async function adjustPartyLedger/)
  assert.match(route, /matches\.length !== 1/)
  assert.match(route, /Multiple .*ledger records match this name/)
  assert.match(route, /ledger balance .* is below the bank settlement/)
  assert.match(route, /currentBalance: record\.currentBalance/)
  assert.match(route, /version: record\.version/)
  assert.doesNotMatch(route, /currentBalance: Math\.max\(0, .*currentBalance/)
})

test('bank reconciliation and reversal always update the matching party sub-ledger', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /adjustPartyLedger\(tx, 'debtor', sale\.partyName, tenant, transaction\.deposit, 'decrease', 'Customer'\)/)
  assert.match(route, /adjustPartyLedger\(tx, 'creditor', purchase\.partyName, tenant, transaction\.withdrawal, 'decrease', 'Supplier'\)/)
  assert.match(route, /adjustPartyLedger\(tx, 'debtor', sale\.partyName, tenant, transaction\.deposit, 'increase', 'Customer'\)/)
  assert.match(route, /adjustPartyLedger\(tx, 'creditor', purchase\.partyName, tenant, transaction\.withdrawal, 'increase', 'Supplier'\)/)
})
