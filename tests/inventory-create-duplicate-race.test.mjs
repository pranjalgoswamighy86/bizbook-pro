import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')", createStart)
const block = source.slice(createStart, updateStart)

test('inventory duplicate detection and creation share one serializable transaction', () => {
  assert.ok(block.includes('db.$transaction(async (tx)'))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
  assert.ok(block.includes('tx.inventoryItem.findMany'))
  assert.ok(block.includes('tx.inventoryItem.create'))
  assert.ok(!block.includes('rawDb.inventoryItem.findMany'))
})

test('inventory duplicate matching is case-insensitive and tenant scoped', () => {
  assert.ok(block.includes('where: { tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('i.name.trim().toLowerCase() === itemName.toLowerCase()'))
  assert.ok(block.includes("error.message === 'DUPLICATE_ITEM'"))
  assert.ok(block.includes("code: 'DUPLICATE_ITEM'"))
})

test('inventory create reports serializable write conflicts without creating an unguarded row', () => {
  assert.ok(block.includes("code === 'P2034'"))
  assert.ok(block.includes('status: 409'))
  assert.ok(block.includes('Inventory item was created concurrently. Refresh and retry.'))
})
