import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const createEnd = source.indexOf("if (action === 'update')", createStart)
const createBlock = source.slice(createStart, createEnd)
const inventoryStart = createBlock.indexOf('// ===== AUTO INVENTORY UPDATE: Stock IN on Purchase =====')
const inventoryEnd = createBlock.indexOf('// ===== AUTO PAYABLES UPDATE =====', inventoryStart)
const inventoryBlock = createBlock.slice(inventoryStart, inventoryEnd)

test('purchase creation loads tenant inventory once outside the line-item loop', () => {
  assert.equal((inventoryBlock.match(/tx\.inventoryItem\.findMany/g) || []).length, 1)
  assert.ok(inventoryBlock.indexOf('tx.inventoryItem.findMany') < inventoryBlock.indexOf('for (const item of items)'))
  const loopStart = inventoryBlock.indexOf('for (const item of items)')
  assert.equal(inventoryBlock.slice(loopStart).includes('tx.inventoryItem.findMany'), false)
})

test('duplicate purchase lines reuse updated stock and newly created inventory items', () => {
  assert.ok(inventoryBlock.includes('existingItem.currentStock = newStock'))
  assert.ok(inventoryBlock.includes('existingItem.purchasePrice = purchasePrice'))
  assert.ok(inventoryBlock.includes('allItems.push(createdItem)'))
})

test('purchase creation prefers exact normalized names and only uses a unique HSN fallback', () => {
  const nameMatch = inventoryBlock.indexOf('const exactNameMatch = allItems.find(i => i.name.trim().toLowerCase() === normalizedItemName)')
  const hsnMatch = inventoryBlock.indexOf('const hsnMatches = item.hsn ? allItems.filter(i => i.hsnCode === item.hsn) : []')
  assert.ok(inventoryBlock.includes('const normalizedItemName = String(item.name).trim().toLowerCase()'))
  assert.ok(nameMatch >= 0)
  assert.ok(hsnMatch > nameMatch)
  assert.ok(inventoryBlock.includes('exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)'))
})
