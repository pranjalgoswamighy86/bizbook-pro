import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const start = source.indexOf("if (action === 'update')")
const end = source.indexOf("if (action === 'delete')", start)
const block = source.slice(start, end)

test('purchase update reverses old stock only with a conditional decrement and tenant scope', () => {
  assert.ok(block.includes('currentStock: existingItem.currentStock'))
  assert.ok(block.includes('purchasePrice: existingItem.purchasePrice'))
  assert.ok(block.includes('version: existingItem.version'))
  assert.ok(block.includes('existingItem.version += 1'))
  assert.ok(block.includes('data: { currentStock: { decrement: quantity }, version: { increment: 1 } }'))
  assert.ok(block.includes('PURCHASE_UPDATE_STOCK_CONFLICT'))
  assert.ok(block.includes('PURCHASE_UPDATE_INVENTORY_MISSING'))
  assert.ok(block.includes('const findPurchaseInventoryItem = (item: any) =>'))
  assert.ok(block.includes('where: { tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('const exactNameMatch = updateInventoryCandidates.find((row) => row.name.trim().toLowerCase() === normalizedItemName)'))
  assert.ok(block.includes('const hsnMatches = item.hsn ? updateInventoryCandidates.filter((row) => row.hsnCode === item.hsn) : []'))
  assert.ok(block.includes('return hsnMatches.length === 1 ? hsnMatches[0] : undefined'))
  assert.ok(block.includes('if (oldPurchase && inventoryItemsChanged)'))
  assert.ok(!block.includes("mode: 'insensitive'"))
  assert.ok(!block.includes('Math.max(0, existingItem.currentStock -'))
})

test('replacement purchase stock is applied with atomic increments', () => {
  assert.ok(block.includes('currentStock: { increment: quantity }'))
  assert.ok(block.includes('existingItem.version += 1'))
  assert.ok(block.includes('tx.inventoryItem.updateMany'))
  assert.ok(block.includes('tx.inventoryItem.create'))
  assert.ok(block.includes('updateInventoryCandidates.push(createdItem)'))
})

test('purchase update stock conflicts roll back and return conflict response', () => {
  assert.ok(block.includes("code === 'P2034'"))
  assert.ok(block.includes('PURCHASE_UPDATE_CONCURRENCY_CONFLICT'))
  assert.ok(block.includes('status: 409'))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
})
