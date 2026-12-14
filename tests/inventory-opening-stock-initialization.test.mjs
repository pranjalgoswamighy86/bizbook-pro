import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const api = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const ui = readFileSync('src/components/modules/inventory.tsx', 'utf8')
const createStart = api.indexOf("if (action === 'create')")
const createEnd = api.indexOf("if (action === 'update')", createStart)
const createBlock = api.slice(createStart, createEnd)

test('new inventory items initialize on-hand stock from opening stock', () => {
  assert.ok(createBlock.includes('const openingStock = hasOpeningStock ? Number(rawData.openingStock)'))
  assert.ok(createBlock.includes('const currentStock = hasCurrentStock ? Number(rawData.currentStock) : openingStock'))
  assert.ok(createBlock.includes('data.openingStock = openingStock'))
  assert.ok(createBlock.includes('data.currentStock = currentStock'))
  assert.ok(createBlock.includes('data.value = roundTo2(currentStock * (Number(data.purchasePrice) || 0))'))
})

test('inventory API rejects contradictory opening and initial stock quantities', () => {
  assert.ok(createBlock.includes('INVENTORY_OPENING_STOCK_MISMATCH'))
  assert.ok(createBlock.includes('Math.abs(openingStock - currentStock) > 0.000001'))
  assert.ok(createBlock.includes('status: 400'))
})

test('inventory form exposes one initial quantity and mirrors it to current stock', () => {
  assert.ok(ui.includes('currentStock: form.openingStock'))
  assert.ok(ui.includes('currentStock: Number(e.target.value)'))
  assert.ok(!ui.includes('<div><Label>Current Stock</Label>'))
})
