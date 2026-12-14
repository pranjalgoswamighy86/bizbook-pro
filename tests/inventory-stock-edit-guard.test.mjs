import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const ui = readFileSync('src/components/modules/inventory.tsx', 'utf8')

const updateStart = route.indexOf("if (action === 'update')")
const deleteStart = route.indexOf("if (action === 'delete')", updateStart)
const updateBlock = route.slice(updateStart, deleteStart)

test('general inventory edits reject direct opening/current stock and valuation writes', () => {
  assert.ok(updateBlock.includes("const protectedStockFields = ['openingStock', 'currentStock', 'value']"))
  assert.ok(updateBlock.includes("code: 'STOCK_CHANGE_REQUIRES_ADJUSTMENT'"))
  assert.ok(updateBlock.includes('attemptedStockEdits.length > 0'))
  assert.ok(updateBlock.includes("'purchasePrice', 'salePrice', 'mrp', 'minStock', 'gstRate'"))
  assert.ok(!updateBlock.includes("'openingStock', 'currentStock', 'minStock'"))
})

test('inventory edit UI makes stock read-only and omits stock balances from update payload', () => {
  assert.match(ui, /Object\.entries\(form\)\.filter\(\(\[key\]\) => key !== 'openingStock' && key !== 'currentStock'\)/)
  assert.match(ui, /value=\{form\.openingStock \|\| ''\} disabled=\{!!editingId\}/)
  assert.ok(!/value=\{form\.currentStock \|\| ''\}/.test(ui), 'current stock is derived from opening stock at creation and is not independently editable')
  assert.ok(ui.includes('Use Stock In / Stock Out'))
})

test('inventory table labels the opening-to-closing difference as net change, not stock-in/out movement', () => {
  assert.ok(ui.includes('Net change</TableHead>'))
  assert.ok(ui.includes('const netStockChange = i.currentStock - i.openingStock'))
  assert.ok(!ui.includes('Stock in</TableHead>'))
  assert.ok(!ui.includes('Stock out</TableHead>'))
  assert.ok(!ui.includes('const stockIn = Math.max(0, i.currentStock - i.openingStock)'))
  assert.ok(!ui.includes('const stockOut = Math.max(0, i.openingStock - i.currentStock)'))
})
