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

test('inventory edit valuation is recalculated from the guarded stock and price snapshot', () => {
  assert.ok(updateBlock.includes('const stock = data.currentStock !== undefined ? Number(data.currentStock) : existing.currentStock'))
  assert.ok(updateBlock.includes('const price = data.purchasePrice !== undefined ? Number(data.purchasePrice) : existing.purchasePrice'))
  assert.ok(updateBlock.includes('data.value = stock * price'))
})
