import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const inventorySection = readFileSync('src/lib/sale-finalization.ts', 'utf8').slice(readFileSync('src/lib/sale-finalization.ts', 'utf8').indexOf('// 2. Inventory deduction'), readFileSync('src/lib/sale-finalization.ts', 'utf8').indexOf('// 3. Receivables update'))

test('selling a finished product deducts finished stock without consuming its BOM again', () => {
  const start = inventorySection.indexOf("if (existingItem.itemType === 'FINISHED_PRODUCT')")
  const end = inventorySection.indexOf('} else {', start)
  const finishedProductBranch = inventorySection.slice(start, end)
  assert.match(finishedProductBranch, /currentStock: \{ gte: quantity \}/)
  assert.match(finishedProductBranch, /currentStock: \{ decrement: quantity \}/)
  assert.doesNotMatch(finishedProductBranch, /product\.ingredients|ingredient\.quantity|qtyNeeded/)
  assert.match(finishedProductBranch, /Production already consumes BOM raw materials/)
})

test('ordinary stock-tracked items retain guarded stock deduction on sale', () => {
  assert.match(inventorySection, /currentStock: \{ gte: quantity \}/)
  assert.match(inventorySection, /Insufficient physical inventory balance/)
})

const aiImportSource = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('AI-imported sales deduct finished inventory without consuming BOM ingredients again', () => {
  const start = aiImportSource.indexOf('async function syncInventoryForImportedSale')
  const end = aiImportSource.indexOf('async function syncInventoryForImportedPurchase', start)
  const importedSale = aiImportSource.slice(start, end)
  assert.ok(start >= 0 && end > start, 'imported sale inventory synchronizer exists')
  assert.doesNotMatch(importedSale, /product\.ingredients|ingredient\.quantity|qtyNeeded/)
  assert.match(importedSale, /currentStock: \{ gte: qty \}/)
  assert.match(importedSale, /currentStock: \{ decrement: qty \}/)
})
