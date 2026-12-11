import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const updateStart = source.indexOf("if (action === 'update')")
const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
const updateBlock = source.slice(updateStart, deleteStart)

test('inventory edits use optimistic guards for version, stock, and purchase price', () => {
  assert.ok(updateBlock.includes('version: existing.version'))
  assert.ok(updateBlock.includes('currentStock: existing.currentStock'))
  assert.ok(updateBlock.includes('purchasePrice: existing.purchasePrice'))
  assert.ok(updateBlock.includes('version: { increment: 1 }'))
  assert.ok(updateBlock.includes('changed.count !== 1'))
  assert.ok(updateBlock.includes('status: 409'))
})

test('general inventory edits reject direct stock and valuation writes', () => {
  assert.ok(updateBlock.includes("const protectedStockFields = ['openingStock', 'currentStock', 'value']"))
  assert.ok(updateBlock.includes("code: 'STOCK_CHANGE_REQUIRES_ADJUSTMENT'"))
  assert.ok(updateBlock.includes('status: 422'))
  assert.ok(!updateBlock.includes('const stock = data.currentStock !== undefined'))
  assert.ok(!updateBlock.includes('data.currentStock ='))
})

test('purchase-price corrections revalue only the unchanged on-hand quantity', () => {
  assert.ok(updateBlock.includes('data.value = existing.currentStock * Number(data.purchasePrice)'))
  assert.ok(updateBlock.includes('currentStock: existing.currentStock'))
  assert.ok(updateBlock.includes('purchasePrice: existing.purchasePrice'))
})
