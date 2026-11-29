import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const start = source.indexOf("if (action === 'update')")
const end = source.indexOf("if (action === 'delete')", start)
const block = source.slice(start, end)

test('purchase update reverses old stock only with a conditional decrement and tenant scope', () => {
  assert.ok(block.includes('currentStock: { gte: quantity }'))
  assert.ok(block.includes('data: { currentStock: { decrement: quantity } }'))
  assert.ok(block.includes('PURCHASE_UPDATE_STOCK_CONFLICT'))
  assert.ok(block.includes('PURCHASE_UPDATE_INVENTORY_MISSING'))
  assert.ok(block.includes("mode: 'insensitive'"))
  assert.ok(!block.includes('Math.max(0, existingItem.currentStock -'))
})

test('replacement purchase stock is applied with atomic increments', () => {
  assert.ok(block.includes('currentStock: { increment: quantity }'))
  assert.ok(block.includes('tx.inventoryItem.updateMany'))
  assert.ok(block.includes('tx.inventoryItem.create'))
})

test('purchase update stock conflicts roll back and return conflict response', () => {
  assert.ok(block.includes("code === 'P2034'"))
  assert.ok(block.includes('PURCHASE_UPDATE_CONCURRENCY_CONFLICT'))
  assert.ok(block.includes('status: 409'))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
})
