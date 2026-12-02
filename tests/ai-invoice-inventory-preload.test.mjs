import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')
const inventoryStart = source.indexOf('// Load tenant inventory once and keep the snapshot synchronized for')
const inventoryEnd = source.indexOf('return NextResponse.json({\n          analysis,\n          autoSaved: true', inventoryStart)
const inventoryBlock = source.slice(inventoryStart, inventoryEnd)

test('AI invoice auto-save loads tenant inventory once outside the item loop', () => {
  assert.equal((inventoryBlock.match(/tx\.inventoryItem\.findMany/g) || []).length, 1)
  assert.ok(inventoryBlock.indexOf('tx.inventoryItem.findMany') < inventoryBlock.indexOf('for (const item of items)'))
  const loopStart = inventoryBlock.indexOf('for (const item of items)')
  assert.equal(inventoryBlock.slice(loopStart).includes('tx.inventoryItem.findMany'), false)
})

test('duplicate AI invoice lines reuse updated and newly created inventory items', () => {
  assert.ok(inventoryBlock.includes('existingItem.currentStock = newStock'))
  assert.ok(inventoryBlock.includes('existingItem.purchasePrice = purchasePrice'))
  assert.ok(inventoryBlock.includes('allItems.push(createdItem)'))
  assert.ok(inventoryBlock.includes('i.name.toLowerCase() === item.name.toLowerCase()'))
  assert.ok(inventoryBlock.includes('(item.hsn && i.hsnCode === item.hsn)'))
})
