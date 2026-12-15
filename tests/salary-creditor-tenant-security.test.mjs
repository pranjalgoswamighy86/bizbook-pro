import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('salary disbursement creditor lookup and balance update are tenant and soft-delete scoped with a concurrency guard', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  const lookup = `tx.creditor.findFirst({
            where: { id: salaryPayment.creditorId, tenantId: access.tenantId, isDeleted: false },
          })`
  const update = `tx.creditor.updateMany({
              where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false, currentBalance: creditor.currentBalance },
              data: { currentBalance: Math.max(0, creditor.currentBalance - numAmount) },
            })`
  assert.ok(route.includes(lookup), 'linked creditor must be found only within tenant and active rows')
  assert.ok(route.includes(update), 'creditor balance mutation must be tenant scoped and compare-and-swap guarded')
  assert.match(route, /if \(balanceUpdate\.count !== 1\) throw new Error\('Salary creditor balance changed concurrently; retry the disbursement'\)/)
  assert.match(route, /tx\.salaryPayment\.updateMany\(\{\s*where: \{ id: salaryPayment\.id, tenantId: access\.tenantId, isDeleted: false, status: salaryPayment\.status \}/)
  assert.doesNotMatch(route, /tx\.creditor\.findUnique\(\{ where: \{ id: salaryPayment\.creditorId \} \}\)/)
})


test('salary amounts are normalized to paise and reject non-finite values', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  assert.equal((route.match(/const numAmount = roundTo2\(Number\(amount\)\)/g) || []).length, 2)
  assert.equal((route.match(/!Number\.isFinite\(numAmount\) \|\| numAmount <= 0/g) || []).length, 2)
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
