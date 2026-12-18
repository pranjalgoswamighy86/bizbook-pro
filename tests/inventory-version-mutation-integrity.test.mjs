import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sales = read('../src/app/api/sales/route.ts') + read('../src/lib/sale-finalization.ts')
const production = read('../src/app/api/products/route.ts')
const purchases = read('../src/app/api/purchases/route.ts')
const inventory = read('../src/app/api/inventory/route.ts')
const invoice = read('../src/app/api/analyze-invoice/route.ts')
const aiImport = read('../src/app/api/ai-import/route.ts')

test('sales stock deductions and restorations advance inventory versions without re-consuming BOM materials', () => {
  assert.equal((sales.match(/currentStock: \{ decrement: (?:quantity|consumeQty) \}, version: \{ increment: 1 \}/g) || []).length, 3)
  assert.equal((sales.match(/currentStock: \{ increment: restoreQty \}, version: \{ increment: 1 \}/g) || []).length, 1)
  assert.doesNotMatch(sales, /currentStock: newRawStock/)
  assert.doesNotMatch(sales, /rawItem\.purchasePrice/)
  assert.match(sales, /currentStock: newStock, value: roundTo2\(newStock \* existingItem\.purchasePrice\), version: \{ increment: 1 \}/)
})

test('production raw-material consumption and finished-stock receipt advance versions', () => {
  assert.match(production, /currentStock: snapshot\.inventoryItem\.currentStock/)
  assert.match(production, /currentStock: change\.newStock,[\s\S]*?version: \{ increment: 1 \}/)
  assert.match(production, /currentStock: finishedItem\.currentStock,[\s\S]*?currentStock: valuation\.finishedStock,[\s\S]*?version: \{ increment: 1 \}/)
})

test('purchase edits and deletions advance versions for every stock change', () => {
  assert.equal((purchases.match(/currentStock: \{ decrement: quantity \}, version: \{ increment: 1 \}/g) || []).length, 2)
  assert.match(purchases, /currentStock: \{ increment: quantity \},\s*purchasePrice,\s*value: roundTo2\(newStock \* purchasePrice\),\s*version: \{ increment: 1 \}/)
})

test('manual stock adjustments advance inventory version', () => {
  assert.match(inventory, /currentStock: type === 'in' \? \{ increment: quantity \} : \{ decrement: quantity \}, version: \{ increment: 1 \}/)
})

test('AI-imported sales and AI invoice receipts advance inventory versions', () => {
  assert.match(aiImport, /currentStock: \{ decrement: qty \},[\s\S]*?version: \{ increment: 1 \}/)
  assert.match(invoice, /currentStock: \{ increment: item\.qty \},\s*version: \{ increment: 1 \},/)
})
