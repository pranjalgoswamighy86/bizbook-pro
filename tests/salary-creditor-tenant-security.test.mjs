import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('salary disbursement creditor lookup and balance update are tenant and soft-delete scoped with a concurrency guard', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  assert.ok(route.includes('tx.creditor.findFirst({'))
  assert.ok(route.includes('where: { id: salaryPayment.creditorId, tenantId: access.tenantId, isDeleted: false }'), 'linked creditor lookup must be tenant scoped and exclude deleted rows')
  assert.ok(route.includes('currentBalance: { equals: creditor.currentBalance, gte: numAmount }'))
  assert.ok(route.includes('data: { currentBalance: { decrement: numAmount } }'))
  assert.ok(route.includes('Salary creditor balance is insufficient or changed concurrently; reconcile and retry the disbursement'))
  assert.match(route, /tx\.salaryPayment\.updateMany\(\{\s*where: \{ id: salaryPayment\.id, tenantId: access\.tenantId, isDeleted: false, status: salaryPayment\.status \}/)
  assert.doesNotMatch(route, /tx\.creditor\.findUnique\(\{ where: \{ id: salaryPayment\.creditorId \} \}\)/)
})

test('salary amounts are normalized to paise and reject non-finite values', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  assert.equal((route.match(/const numAmount = roundTo2\(Number\(amount\)\)/g) || []).length, 2)
  assert.equal((route.match(/!Number\.isFinite\(numAmount\) \|\| numAmount <= 0/g) || []).length, 3)
  assert.match(route, /const numAmount = roundTo2\(Number\(salaryPayment\.amount\)\)/)
})

test('salary disbursement fails closed when creditor is missing or has insufficient balance', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  assert.match(route, /if \(!salaryPayment\.creditorId\)\s*\{\s*throw new Error\('Salary creditor link is missing/)
  assert.match(route, /if \(!creditor\) throw new Error\('Linked salary creditor was not found/)
  assert.match(route, /currentBalance: \{ equals: creditor\.currentBalance, gte: numAmount \}/)
  assert.match(route, /currentBalance: \{ decrement: numAmount \}/)
  assert.doesNotMatch(route, /Math\.max\(0, creditor\.currentBalance - numAmount\)/)
})

test('salary disbursement accepts only accrued DUE salary records', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'mark-salary-paid')")
  const end = route.indexOf("if (action === 'salary-history')", start)
  const block = route.slice(start, end)
  assert.match(block, /if \(salaryPayment\.status !== 'DUE'\)/)
  assert.match(block, /code: 'SALARY_NOT_DUE'/)
  assert.match(block, /}, \{ status: 409 \}\)/)
  assert.match(block, /where: \{ id: salaryPayment\.id, tenantId: access\.tenantId, isDeleted: false, status: salaryPayment\.status \}/)
})
