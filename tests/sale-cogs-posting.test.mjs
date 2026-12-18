import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const finalizer = readFileSync('src/lib/sale-finalization.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')")
const deleteStart = source.indexOf("if (action === 'delete')")
const createBlock = finalizer
const updateBlock = source.slice(updateStart, deleteStart)

test('sale creation posts COGS and inventory relief using tenant inventory purchase cost', () => {
  assert.match(createBlock, /let cogsAmount = 0/)
  assert.match(createBlock, /const unitCost = Number\(existingItem\.purchasePrice\)/)
  assert.match(createBlock, /cogsAmount \+= roundTo2\(existingItem\.currentStock \* unitCost\) - roundTo2\(\(existingItem\.currentStock - costQuantity\) \* unitCost\)/)
  assert.match(createBlock, /accountCode: '50100', name: 'Cost of Goods Sold', type: 'Expense'/)
  assert.match(createBlock, /accountCode: '10400', name: 'Inventory', type: 'Asset'/)
  assert.match(createBlock, /if \(roundedCogsAmount > 0\)/)
  assert.match(createBlock, /accountId: cogsAccount\.id, debit: roundedCogsAmount, credit: 0/)
  assert.match(createBlock, /accountId: inventoryAccount\.id, debit: 0, credit: roundedCogsAmount/)
})

test('sale updates reverse prior COGS journal lines and post replacement COGS', () => {
  assert.match(updateBlock, /let updatedCogsAmount = 0/)
  assert.match(updateBlock, /updatedCogsAmount \+= roundTo2\(existingItem\.currentStock \* unitCost\) - roundTo2\(\(existingItem\.currentStock - costQuantity\) \* unitCost\)/)
  assert.match(updateBlock, /if \(roundedUpdatedCogsAmount > 0\)/)
  assert.match(updateBlock, /accountId: cogsAccount\.id, debit: roundedUpdatedCogsAmount, credit: 0/)
  assert.match(updateBlock, /accountId: inventoryAccount\.id, debit: 0, credit: roundedUpdatedCogsAmount/)
  assert.match(updateBlock, /existingSaleJEs = await tx\.journalEntry\.findMany/)
  assert.match(updateBlock, /lines: \{\s*create: existingJE\.lines\.map\(l => \(\{/)
})

test('service sales do not create inventory cost and deletion reverses the complete sale journal', () => {
  assert.match(createBlock, /if \(item\.saleItemType === 'SERVICE'\) continue/)
  assert.match(updateBlock, /if \(item\.saleItemType === 'SERVICE'\) continue/)
  const deleteBlock = source.slice(deleteStart)
  assert.match(deleteBlock, /allSaleJEs = await tx\.journalEntry\.findMany/)
  assert.match(deleteBlock, /lines: \{\s*create: reversalLines/)
})
