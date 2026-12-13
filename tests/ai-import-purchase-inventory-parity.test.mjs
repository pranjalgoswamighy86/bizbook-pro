import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const start = source.indexOf('async function syncInventoryForImportedPurchase')
const end = source.indexOf('/** Keep import-side customer/supplier', start)
const block = source.slice(start, end)

test('AI-import purchase prefers exact item names and only uses an unambiguous HSN fallback', () => {
  assert.ok(start >= 0 && end > start)
  assert.match(block, /name: \{ equals: item\.name \}/)
  assert.match(block, /const hsnMatches = !exactNameMatch && item\.hsn/)
  assert.match(block, /take: 2/)
  assert.match(block, /hsnMatches\.length === 1/)
  assert.doesNotMatch(block, /OR: \[\{ name:/)
})

test('AI-imported new purchase stock uses the same default item classification as live purchases', () => {
  assert.match(block, /itemType: 'RAW_MATERIAL'/)
  assert.doesNotMatch(block, /itemType: 'FINISHED_PRODUCT'/)
})


const importRoute = source

test('AI-imported purchase payment status is normalized from the settled amount', () => {
  const purchaseStart = importRoute.indexOf('// PURCHASES — transactional + GL posting + dedup')
  const expenseStart = importRoute.indexOf('// EXPENSES — transactional + GL posting + dedup', purchaseStart)
  const purchaseBlock = importRoute.slice(purchaseStart, expenseStart)
  assert.match(purchaseBlock, /let normalizedPaymentStatus: 'UNPAID' \| 'PARTIAL' \| 'PAID'/)
  assert.match(purchaseBlock, /isCashPurchase \|\| requestedPaymentStatus === 'PAID'/)
  assert.match(purchaseBlock, /amountPaid >= totalAmount - 0\.01/)
  assert.match(purchaseBlock, /else if \(amountPaid <= 0\.01\)/)
  assert.match(purchaseBlock, /normalizedPaymentStatus = 'PARTIAL'/)
  assert.match(purchaseBlock, /paymentStatus: normalizedPaymentStatus/)
})
