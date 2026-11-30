import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const start = source.indexOf("if (action === 'update')")
const end = source.indexOf("if (action === 'delete')", start)
const block = source.slice(start, end)
const catchBlock = source.slice(source.lastIndexOf('} catch (error: any)'))

test('sale update reloads the authoritative sale inside a serializable transaction', () => {
  assert.ok(block.includes("tx.sale.findFirst({\n          where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("}, { isolationLevel: 'Serializable' })"))
})

test('sale update scopes the write by tenant and soft-delete state', () => {
  assert.ok(block.includes("tx.sale.updateMany({\n          where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("if (updateResult.count !== 1) throw new Error('SALE_NOT_FOUND')"))
})

test('sale update never resolves BOM inventory by globally unique ID alone', () => {
  assert.ok(!block.includes('findUnique({ where: { id: ingredient.inventoryItemId } })'))
  assert.equal((block.match(/id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false/g) || []).length, 2)
  assert.equal((block.match(/SALE_BOM_INVENTORY_MISSING/g) || []).length, 2)
})

test('sale update blocks missing inventory references instead of silently skipping stock changes', () => {
  assert.ok(block.includes('SALE_INVENTORY_MISSING: Cannot reverse stock'))
  assert.ok(block.includes('Inventory item "${item.name}" is not registered in this tenant'))
  assert.ok(catchBlock.includes('SALE_INVENTORY_INTEGRITY_CONFLICT'))
})

test('sale update uses persisted replacement items and balances receivables from the updated sale', () => {
  assert.ok(block.includes("const newItems = JSON.parse(sale.items || '[]')"))
  assert.ok(block.includes('const newDue = roundTo2(sale.totalAmount - (sale.amountReceived || 0))'))
})

test('sale update maps serialization conflicts to HTTP 409', () => {
  assert.ok(catchBlock.includes("code === 'P2034'"))
  assert.ok(catchBlock.includes('SALE_STOCK_CONCURRENCY_CONFLICT'))
})
