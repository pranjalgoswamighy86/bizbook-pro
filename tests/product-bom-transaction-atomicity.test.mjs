import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/products/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')")
const deleteStart = source.indexOf("if (action === 'delete')")
const createBlock = source.slice(createStart, updateStart)
const updateBlock = source.slice(updateStart, deleteStart)

test('product creation commits product, BOM rows and finished inventory atomically', () => {
  assert.match(createBlock, /db\.\$transaction\(async \(tx\)/)
  assert.match(createBlock, /tx\.product\.create\(/)
  assert.match(createBlock, /tx\.productIngredient\.createMany\(/)
  assert.match(createBlock, /tx\.inventoryItem\.create\(/)
  assert.match(createBlock, /isolationLevel: 'Serializable'/)
  assert.doesNotMatch(createBlock, /await db\.(product|productIngredient|inventoryItem)\./)
})

test('product update commits product, BOM replacement and linked inventory together', () => {
  assert.match(updateBlock, /db\.\$transaction\(async \(tx\)/)
  assert.match(updateBlock, /tx\.product\.updateMany\(/)
  assert.match(updateBlock, /tx\.productIngredient\.deleteMany\(/)
  assert.match(updateBlock, /tx\.productIngredient\.createMany\(/)
  assert.match(updateBlock, /tx\.inventoryItem\.updateMany\(/)
  assert.match(updateBlock, /isolationLevel: 'Serializable'/)
  assert.doesNotMatch(updateBlock, /await db\.(product|productIngredient|inventoryItem)\./)
})

test('renaming a product updates its linked inventory using the original product name', () => {
  assert.match(updateBlock, /name: existing\.name/)
  assert.match(updateBlock, /const linkedInventory = await tx\.inventoryItem\.findFirst/)
  assert.match(updateBlock, /name !== undefined && \{ name \}/)
})

test('product deletion soft-archives the product without deleting its BOM', () => {
  const deleteStart = source.indexOf("if (action === 'delete')")
  const listStart = source.indexOf("if (action === 'list')", deleteStart)
  const deleteBlock = source.slice(deleteStart, listStart)
  assert.match(deleteBlock, /db\.\$transaction\(async \(tx\)/)
  assert.doesNotMatch(deleteBlock, /tx\.productIngredient\.deleteMany\(/)
  assert.match(deleteBlock, /tx\.product\.updateMany\(/)
  assert.match(deleteBlock, /deleted\.count !== 1/)
  assert.match(deleteBlock, /isolationLevel: 'Serializable'/)
  assert.doesNotMatch(deleteBlock, /await db\.(product|productIngredient)\./)
  assert.match(deleteBlock, /retaining its recipe preserves recoverable setup/)
  assert.match(deleteBlock, /Preserve linked finished-goods inventory and its stock history/)
})
