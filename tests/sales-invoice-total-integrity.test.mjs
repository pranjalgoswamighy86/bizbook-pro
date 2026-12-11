import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')", createStart)
const createBlock = source.slice(createStart, updateStart)

test('sale creation validates discount bounds before any transaction writes', () => {
  const discountValidation = createBlock.indexOf('if (data.discountPercent < 0 || data.discountPercent > 100)')
  const transaction = createBlock.indexOf('await db.$transaction', discountValidation)
  assert.ok(discountValidation >= 0, 'sale discount must be constrained to 0–100%')
  assert.ok(transaction > discountValidation, 'discount validation must run before transaction writes')
  assert.match(createBlock.slice(discountValidation, transaction), /code: 'INVALID_SALE_DISCOUNT'/)
})

test('sale creation enforces subtotal minus discount plus GST equals invoice total', () => {
  const formula = createBlock.indexOf('const expectedTotalAmount = roundTo2(data.subtotal - saleDiscountAmount + data.gstAmount)')
  const mismatch = createBlock.indexOf("code: 'SALE_TOTAL_MISMATCH'", formula)
  const canonicalize = createBlock.indexOf('data.totalAmount = expectedTotalAmount', mismatch)
  const transaction = createBlock.indexOf('await db.$transaction', canonicalize)
  assert.ok(formula >= 0, 'invoice total must use the same discount and GST formula as the ledger')
  assert.ok(mismatch > formula, 'mismatched invoice totals must be rejected')
  assert.ok(canonicalize > mismatch, 'accepted totals must be canonicalized')
  assert.ok(transaction > canonicalize, 'all checks must happen before posting')
})

test('rounded sale total examples reconcile with gross revenue, discount and GST', () => {
  const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100
  const cases = [
    { subtotal: 1000, discount: 0, gst: 180, expected: 1180 },
    { subtotal: 1000, discount: 10, gst: 162, expected: 1062 },
    { subtotal: 999.99, discount: 12.5, gst: 157.5, expected: 1032.49 },
    { subtotal: 500, discount: 100, gst: 0, expected: 0 },
    { subtotal: 500, discount: 100, gst: 90, expected: 90 },
    { subtotal: 100, discount: 0, gst: 0, expected: 100 },
  ]

  for (const item of cases) {
    const discountAmount = round2(item.subtotal * item.discount / 100)
    const total = round2(item.subtotal - discountAmount + item.gst)
    assert.equal(total, item.expected)
    const debit = round2(total + discountAmount)
    const credit = round2(item.subtotal + item.gst)
    assert.equal(debit, credit)
  }
})
