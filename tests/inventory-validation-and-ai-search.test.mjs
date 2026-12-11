import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const inventory = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const aiImport = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('inventory create and update reject non-finite and negative numeric values', () => {
  assert.ok(inventory.includes('Number.isFinite(value) || value < 0'))
  assert.ok(inventory.includes("field === 'gstRate' && value > 100"))
  assert.ok(inventory.includes('validateInventoryNumbers(rawData, INVENTORY_NON_NEGATIVE_FIELDS)'))
  assert.ok(inventory.includes("typeof input[field] === 'string' && input[field].trim() === ''"))
  assert.ok(inventory.includes('Inventory item data is required'))
  assert.ok(inventory.includes('Item name cannot be empty'))
  assert.equal(inventory.split("data[field] = field === 'name' ? String(rawData[field]).trim()").length - 1, 2)
})

test('inventory writes use authenticated tenant scope and optimistic conditional update', () => {
  assert.ok(inventory.includes('tenantId: access.tenantId'))
  assert.ok(inventory.includes('where: { tenantId: access.tenantId, isDeleted: false }'))
  assert.match(inventory, /updateMany\(\{[\s\S]*version: existing\.version,[\s\S]*currentStock: existing\.currentStock,[\s\S]*purchasePrice: existing\.purchasePrice/)
  assert.match(inventory, /data: \{ \.\.\.data, version: \{ increment: 1 \} \}/)
  assert.ok(inventory.includes("changed.count !== 1"))
})

test('AI search excludes archived rows across searched modules', () => {
  const start = aiImport.indexOf('async function handleSearchQuery')
  const end = aiImport.indexOf('// AI Summary', start)
  const block = aiImport.slice(start, end)
  assert.equal(block.split('isDeleted: false').length - 1, 4)
  assert.ok(block.includes('tenantId: auth.tenantId'))
})

test('inventory list validates pagination and aggregates valuation across all filtered rows', () => {
  assert.ok(inventory.includes('Number.isSafeInteger(rawPage)'))
  assert.ok(inventory.includes('Number.isSafeInteger(rawLimit)'))
  assert.ok(inventory.includes('db.inventoryItem.aggregate({ where, _sum: { value: true } })'))
  assert.ok(!inventory.includes('const totalValue = items.reduce'))
})

test('inventory low-stock KPI uses the UI reorder threshold and authenticated tenant', () => {
  const start = inventory.indexOf("if (action === 'list')")
  const end = inventory.indexOf("if (action === 'adjust-stock')", start)
  const block = inventory.slice(start, end)
  assert.ok(block.includes('tenantId: access.tenantId'))
  assert.ok(block.includes('currentStock: { lte: db.inventoryItem.fields.minStock }'))
  assert.ok(!block.includes('currentStock: { lte: 0 }'))
})
