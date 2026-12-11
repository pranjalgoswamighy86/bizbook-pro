import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const inventory = readFileSync('src/app/api/inventory/route.ts', 'utf8')

test('inventory archive is tenant-scoped and atomic', () => {
  const start = inventory.indexOf("if (action === 'delete')")
  const end = inventory.indexOf("if (action === 'list')", start)
  const block = inventory.slice(start, end)
  assert.ok(block.includes("db.$transaction(async (tx)"))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
  assert.ok(block.includes("tenantId: access.tenantId"))
  assert.ok(block.includes("currentStock: 0"))
  assert.ok(block.includes("version: existing.version"))
  assert.ok(block.includes("version: { increment: 1 }"))
  assert.ok(!block.includes("db.inventoryItem.update({ where: { id }"))
})

test('inventory archive refuses on-hand stock, active batches, and active BOM usage', () => {
  const start = inventory.indexOf("if (action === 'delete')")
  const end = inventory.indexOf("if (action === 'list')", start)
  const block = inventory.slice(start, end)
  assert.ok(block.includes("existing.currentStock !== 0"))
  assert.ok(block.includes("tx.batch.findFirst"))
  assert.ok(block.includes("isActive: true, quantity: { gt: 0 }"))
  assert.ok(block.includes("tx.productIngredient.findFirst"))
  assert.ok(block.includes("product: { tenantId: access.tenantId, isDeleted: false, isActive: true }"))
  assert.ok(block.includes("INVENTORY_ITEM_USED_IN_ACTIVE_BOM"))
})

test('inventory archive reports dependency and concurrency conflicts without deleting references', () => {
  assert.ok(inventory.includes("INVENTORY_ITEM_HAS_ACTIVE_BATCH"))
  assert.ok(inventory.includes("INVENTORY_ITEM_USED_IN_ACTIVE_BOM"))
  assert.ok(inventory.includes("INVENTORY_ITEM_ARCHIVE_CONFLICT"))
  assert.ok(inventory.includes("await tx.auditLog.create({"))
  assert.ok(inventory.includes("changes: JSON.stringify({ action: 'archive', currentStock: 0 })"))
})
