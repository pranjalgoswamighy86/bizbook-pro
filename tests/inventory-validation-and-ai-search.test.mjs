import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const inventory = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const aiImport = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('inventory create and update reject non-finite and negative numeric values', () => {
  assert.match(inventory, /Number\\.isFinite\\(value\\) \\|\\| value < 0/)
  assert.match(inventory, /field === 'gstRate' && value > 100/)
  assert.match(inventory, /validateInventoryNumbers\\(rawData, INVENTORY_NON_NEGATIVE_FIELDS\\)/)
  assert.match(inventory, /typeof input\\[field\\] === 'string' && input\\[field\\]\\.trim\\(\\) === ''/)
  assert.match(inventory, /Inventory item data is required/)
  assert.match(inventory, /Item name cannot be empty/)
  assert.equal((inventory.match(/data\\[field\\] = field === 'name' \\? String\\(rawData\\[field\\]\\)\\.trim\\(\\)/g) || []).length, 2)
})

test('inventory writes use authenticated tenant scope and conditional update', () => {
  assert.match(inventory, /tenantId: access\\.tenantId/)
  assert.match(inventory, /where: \\{ tenantId: access\\.tenantId, isDeleted: false \\}/)
  assert.match(inventory, /updateMany\\(\\{ where: \\{ id, tenantId: access\\.tenantId, isDeleted: false \\}/)
})

test('AI search excludes archived rows across searched modules', () => {
  const start = aiImport.indexOf('async function handleSearchQuery')
  const end = aiImport.indexOf('// AI Summary', start)
  const block = aiImport.slice(start, end)
  assert.equal((block.match(/isDeleted: false/g) || []).length, 4)
  assert.match(block, /tenantId: auth\\.tenantId/)
})

test('inventory list validates pagination and aggregates valuation across all filtered rows', () => {
  assert.match(inventory, /Number\\.isSafeInteger\\(rawPage\\)/)
  assert.match(inventory, /Number\\.isSafeInteger\\(rawLimit\\)/)
  assert.match(inventory, /db\\.inventoryItem\\.aggregate\\(\\{ where, _sum: \\{ value: true \\} \\}\\)/)
  assert.doesNotMatch(inventory, /const totalValue = items\\.reduce/)
})

test('inventory low-stock KPI uses the UI reorder threshold and authenticated tenant', () => {
  const start = inventory.indexOf("if (action === 'list')")
  const end = inventory.indexOf("if (action === 'adjust-stock')", start)
  const block = inventory.slice(start, end)
  assert.match(block, /tenantId: access\\.tenantId/)
  assert.match(block, /currentStock: \\{ lte: db\\.inventoryItem\\.fields\\.minStock \\}/)
  assert.doesNotMatch(block, /currentStock: \\{ lte: 0 \\}/)
})
