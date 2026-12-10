import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('reconciliation remediation scopes financial reads and compare-and-swap writes to its tenant', () => {
  const source = readFileSync('src/lib/reconciliation-engine.ts', 'utf8')
  assert.match(source, /sale\.findMany\(\{\s*where: \{ id: \{ in: Array\.from\(saleIdsToFix\) \}, tenantId, isDeleted: false \}/)
  assert.match(source, /purchase\.findMany\(\{\s*where: \{ id: \{ in: Array\.from\(purchaseIdsToFix\) \}, tenantId, isDeleted: false \}/)
  assert.match(source, /debtor\.findMany\(\{\s*where: \{ id: \{ in: Array\.from\(debtorIdsToFix\) \}, tenantId, isDeleted: false \}/)
  assert.match(source, /creditor\.findMany\(\{\s*where: \{ id: \{ in: Array\.from\(creditorIdsToFix\) \}, tenantId, isDeleted: false \}/)
  assert.match(source, /where: \{ id: sale\.id, tenantId, isDeleted: false, version: sale\.version, amountReceived: sale\.amountReceived, amountPaid: sale\.amountPaid, totalAmount: sale\.totalAmount \}/)
  assert.match(source, /where: \{ id: purchase\.id, tenantId, isDeleted: false, version: purchase\.version, amountPaid: purchase\.amountPaid, totalAmount: purchase\.totalAmount \}/)
  assert.match(source, /where: \{ id: debtor\.id, tenantId, isDeleted: false, version: debtor\.version, currentBalance: debtor\.currentBalance \}/)
  assert.match(source, /where: \{ id: creditor\.id, tenantId, isDeleted: false, version: creditor\.version, currentBalance: creditor\.currentBalance \}/)
})

test('salary orphan remediation is transactional, tenant scoped, and idempotent', () => {
  const source = readFileSync('src/lib/reconciliation-engine.ts', 'utf8')
  assert.match(source, /prisma\.\$transaction\(async \(tx\) => \{[\s\S]*?salaryPayment\.findFirst\(\{\s*where: \{[\s\S]*?tenantId,[\s\S]*?status: 'DUE',[\s\S]*?creditorId: null/)
  assert.match(source, /creditor\.updateMany\(\{\s*where: \{ id: creditor\.id, tenantId, isDeleted: false \},\s*data: \{ currentBalance: \{ increment: sp\.amount \}, version: \{ increment: 1 \} \}/)
  assert.match(source, /salaryPayment\.updateMany\(\{\s*where: \{[\s\S]*?status: 'DUE',[\s\S]*?creditorId: null,[\s\S]*?data: \{ creditorId: creditor\.id \}/)
  assert.doesNotMatch(source, /salaryPayment\.findUnique\(\{\s*where: \{ id: issue\.recordId \}/)
  assert.doesNotMatch(source, /salaryPayment\.updateMany\([\s\S]*?version: sp\.version/)
})
