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

test('bank statement upload controls are actionable and show all history states', () => {
  const screen = readFileSync('src/components/modules/bank-statement.tsx', 'utf8')
  assert.match(screen, /type="button"[^>]*onClick=\{handleOpenUploadHistory\}/)
  assert.match(screen, /Upload statements via AI Smart Import/)
  assert.match(screen, /setPendingImportCategory\('bank_statement'\); setView\('ai-import'\)/)
  assert.match(screen, /uploadsLoading/)
  assert.match(screen, /role="alert"/)
  assert.match(screen, /<Dialog open=\{showUploads\} onOpenChange=\{setShowUploads\}>/)
  assert.match(screen, /max-h-\[85dvh\]/)
  assert.match(screen, /aria-haspopup="dialog"/)
  assert.match(screen, /No bank statement uploads found/)
  assert.match(screen, /action: 'list-uploads'/)
})

test('bank statement import destination is carried into AI Smart Import', () => {
  const store = readFileSync('src/store/app-store.ts', 'utf8')
  const screen = readFileSync('src/components/modules/ai-import.tsx', 'utf8')
  assert.match(store, /pendingImportCategory: string \| null/)
  assert.match(store, /setPendingImportCategory: \(category: string \| null\) => void/)
  assert.match(screen, /setSelectedCategory\(pendingImportCategory\)/)
  assert.match(screen, /setPendingImportCategory\(null\)/)
})

test('sale bank reconciliation normalizes legacy received and paid fields before settlement', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /const received = Math\.max\(Number\(sale\.amountReceived \?\? 0\), Number\(sale\.amountPaid \?\? 0\)\)/)
  assert.match(route, /const paid = received/)
  assert.match(route, /const outstanding = Math\.max\(0, Number\(sale\.totalAmount\) - received\)/)
})

test('sale bank unreconciliation reverses the normalized settlement without null-field drift', () => {
  const route = readFileSync('src/app/api/bank/route.ts', 'utf8')
  assert.match(route, /const recordedSettlement = Math\.max\(Number\(sale\.amountReceived \?\? 0\), Number\(sale\.amountPaid \?\? 0\)\)/)
  assert.match(route, /const nextReceived = recordedSettlement - transaction\.deposit\s+const nextPaid = nextReceived/)
  assert.match(route, /if \(nextReceived < -0\.01\)/)
})

test('bank reconciliation UI guards a missing tenant and clears its in-flight state', () => {
  const screen = readFileSync('src/components/modules/bank-statement.tsx', 'utf8')
  const handler = screen.slice(screen.indexOf('const handleReconcile'), screen.indexOf('const totalDeposits'))
  assert.match(handler, /if \(!tenant \|\| !matchTransactionId \|\| reconcileLoading\)/)
  assert.match(handler, /Unable to reconcile/)
  assert.match(handler, /finally\s*\{\s*setReconcileLoading\(null\)/)
})
