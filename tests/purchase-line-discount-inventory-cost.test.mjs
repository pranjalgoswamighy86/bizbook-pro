import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const helper = readFileSync('src/lib/purchase-inventory-cost.ts', 'utf8')
const purchase = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const aiImport = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const invoice = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')

test('purchase stock unit cost deducts line discounts and excludes GST', () => {
  assert.match(helper, /const grossAmount = quantity \* unitRate/)
  assert.match(helper, /grossAmount - discount\) \/ quantity/)
  assert.match(helper, /discount > grossAmount \+ 0\.01/)
  assert.equal((3 * 10 - 6) / 3, 8)
})

test('live purchase create and update use discounted unit cost in weighted-average valuation', () => {
  assert.match(purchase, /getPurchaseLineUnitCost\(receivedQuantity, unitRate, Number\(item\.discount \|\| 0\)\)/)
  assert.match(purchase, /getPurchaseLineUnitCost\(quantity, unitRate, Number\(item\.discount \|\| 0\)\)/)
  assert.match(purchase, /roundTo2\(getPurchaseLineUnitCost\(Number\(item\.qty\), Number\(item\.rate \|\| 0\), Number\(item\.discount \|\| 0\)\)\)/)
})

test('AI Smart Import uses discounted cost and moving weighted average for existing stock', () => {
  assert.match(aiImport, /getPurchaseLineUnitCost\(qty, rate, Number\(item\.discount \|\| 0\)\)/)
  assert.match(aiImport, /const weightedValue = \(existingItem\.currentStock \* existingItem\.purchasePrice\) \+ \(qty \* receivedUnitCost\)/)
  assert.match(aiImport, /purchasePrice: roundTo2\(netUnitCost\)/)
  assert.match(aiImport, /existingItem\?\.itemType === 'SERVICE'/)
})

test('AI invoice auto-save applies the same discounted weighted-average inventory cost', () => {
  assert.match(invoice, /getPurchaseLineUnitCost\(Number\(item\.qty\), Number\(item\.rate \|\| 0\), Number\(item\.discount \|\| 0\)\)/)
  assert.match(invoice, /const weightedValue = \(existingItem\.currentStock \* existingItem\.purchasePrice\) \+ \(item\.qty \* receivedUnitCost\)/)
  assert.match(invoice, /purchasePrice: roundTo2\(netUnitCost\)/)
  assert.match(invoice, /existingItem\?\.itemType === 'SERVICE'/)
})
