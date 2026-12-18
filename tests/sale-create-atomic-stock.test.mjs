import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const finalizer = readFileSync('src/lib/sale-finalization.ts', 'utf8')
const start = source.indexOf("if (action === 'create')")
const end = source.indexOf("if (action === 'update')", start)
const block = finalizer
const catchStart = source.indexOf("} catch (error: any) {", source.indexOf('export async function POST'))
const catchEnd = source.indexOf("\n  }\n}", catchStart)
const catchBlock = source.slice(catchStart, catchEnd)

test('sale creation deducts only the sold inventory item with conditional tenant-scoped stock updates', () => {
  assert.ok(block.includes('tx.inventoryItem.updateMany'))
  assert.ok(block.includes('currentStock: { gte: quantity }'))
  assert.ok(block.includes('data: { currentStock: { decrement: quantity }, version: { increment: 1 } }'))
  assert.ok(block.includes('tenantId: access.tenantId, isDeleted: false'))
  assert.ok(!block.includes('qtyNeeded'))
})

test('finished-product sales do not consume BOM ingredients a second time', () => {
  const finishedProductStart = block.indexOf("if (existingItem.itemType === 'FINISHED_PRODUCT')")
  const finishedProductEnd = block.indexOf("} else {", finishedProductStart)
  const finishedProductBranch = block.slice(finishedProductStart, finishedProductEnd)
  assert.ok(finishedProductStart >= 0)
  assert.ok(finishedProductBranch.includes('currentStock: { gte: quantity }'))
  assert.ok(finishedProductBranch.includes('currentStock: { decrement: quantity }'))
  assert.ok(!finishedProductBranch.includes('product.ingredients'))
  assert.ok(!finishedProductBranch.includes('ingredient.inventoryItemId'))
})

test('sale of goods without an inventory record is blocked instead of auto-creating zero stock', () => {
  assert.ok(block.includes('is not registered in this tenant'))
  assert.ok(!block.includes('currentStock: 0'))
  assert.ok(!block.includes('tx.inventoryItem.create'))
})

test('sale inventory lookup prioritizes case-insensitive name and uses HSN only as fallback', () => {
  assert.ok(block.includes("name: { equals: item.name, mode: 'insensitive' }"))
  assert.ok(block.includes('if (!existingItem && item.hsn)'))
  assert.ok(!block.includes('OR: ['))
})

test('sale stock concurrency conflicts return HTTP 409', () => {
  assert.ok(catchBlock.includes("code === 'P2034'"))
  assert.ok(catchBlock.includes('SALE_STOCK_CONCURRENCY_CONFLICT'))
  assert.ok(catchBlock.includes('status: 409'))
})
