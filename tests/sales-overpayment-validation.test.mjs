import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/sales/route.ts', 'utf8')

test('regular sales reject invoice overpayments before any transaction or persistence', () => {
  const guard = route.indexOf("if (!isCashSale && data.amountReceived > data.totalAmount)")
  const transaction = route.indexOf('const sale = await db.$transaction', guard)
  const create = route.indexOf('const sale = await tx.sale.create', guard)

  assert.ok(guard >= 0, 'sale overpayment guard must exist')
  assert.ok(transaction > guard, 'overpayment guard must run before transaction')
  assert.ok(create > guard, 'overpayment guard must run before sale persistence')
  assert.match(route.slice(guard, transaction), /code: 'PAYMENT_EXCEEDS_TOTAL'/)
  assert.match(route.slice(guard, transaction), /status: 422/)
  assert.match(route.slice(guard, transaction), /Record any customer advance separately/)
})

test('regular sale overpayment guard runs after payment normalization and preserves exact settlement', () => {
  const normalized = route.indexOf('data.amountReceived = roundTo2(data.amountReceived)')
  const guard = route.indexOf("if (!isCashSale && data.amountReceived > data.totalAmount)")
  assert.ok(normalized >= 0 && guard > normalized, 'guard must validate normalized currency values')
  assert.match(route.slice(guard, guard + 500), /data.amountReceived > data.totalAmount/)
  assert.doesNotMatch(route.slice(guard, guard + 500), /data.amountReceived >= data.totalAmount/)
})
