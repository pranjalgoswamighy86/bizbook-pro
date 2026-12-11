import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const purchaseRoute = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const importRoute = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('regular purchase creation rejects rounded overpayments before transaction writes', () => {
  const validation = purchaseRoute.indexOf('if (effectiveAmountPaid < 0 || effectiveAmountPaid > data.totalAmount)')
  const transaction = purchaseRoute.indexOf('await db.$transaction', validation)
  assert.ok(validation >= 0, 'purchase API must reject negative payments and overpayments')
  assert.ok(transaction > validation, 'payment validation must run before the transaction starts')
  assert.match(purchaseRoute.slice(validation, transaction), /code: 'INVALID_PURCHASE_AMOUNT_PAID'/)
  assert.match(purchaseRoute.slice(validation, transaction), /status: 422/)
})

test('AI Smart Import rejects purchase overpayments before creating purchase records', () => {
  const amountPaid = importRoute.search(/(?:const|let) amountPaid = requireImportNumber\(p\.amountPaid/)
  const validation = importRoute.indexOf('if (amountPaid > totalAmount)', amountPaid)
  const create = importRoute.indexOf('tx.purchase.create', validation)
  assert.ok(amountPaid >= 0, 'AI-import amountPaid must be parsed')
  assert.ok(validation > amountPaid, 'AI-import must validate parsed amountPaid')
  assert.ok(create > validation, 'AI-import must validate before purchase creation')
  assert.match(importRoute.slice(validation, create), /Purchase amount paid cannot exceed the purchase total/)
})
