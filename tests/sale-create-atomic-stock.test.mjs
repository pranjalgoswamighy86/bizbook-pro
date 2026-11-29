import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const start = source.indexOf("if (action === 'create')")
const end = source.indexOf("if (action === 'update')", start)
const block = source.slice(start, end)
const catchStart = source.indexOf("} catch (error: any) {", source.indexOf('export async function POST'))
const catchEnd = source.indexOf("\n  }\n}", catchStart)
const catchBlock = source.slice(catchStart, catchEnd)

test('sale creation stock deduction is conditional and tenant scoped', () => {
  assert.ok(block.includes('tx.inventoryItem.updateMany'))
  assert.ok(block.includes('currentStock: { gte: qtyNeeded }'))
  assert.ok(block.includes('currentStock: { gte: quantity }'))
  assert.ok(block.includes('data: { currentStock: { decrement: qtyNeeded } }'))
  assert.ok(block.includes('data: { currentStock: { decrement: quantity } }'))
  assert.ok(block.includes('tenantId: access.tenantId, isDeleted: false'))
})

test('BOM ingredients cannot be consumed across tenant boundaries or deleted inventory', () => {
  assert.ok(block.includes('where: { id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('BOM ingredient'))
  assert.ok(block.includes('removed during sale'))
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
