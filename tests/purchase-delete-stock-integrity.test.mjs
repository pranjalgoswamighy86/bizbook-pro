import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const start = source.indexOf("if (action === 'delete')")
const end = source.indexOf("if (action === 'list')", start)
const block = source.slice(start, end)

test('purchase deletion is tenant scoped and serializable', () => {
  assert.ok(block.includes("where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
  assert.ok(block.includes('tx.purchase.updateMany'))
})

test('purchase deletion atomically refuses missing or insufficient inventory', () => {
  assert.ok(block.includes('currentStock: { equals: inventoryItem.currentStock, gte: quantity }'))
  assert.ok(block.includes('purchasePrice: inventoryItem.purchasePrice'))
  assert.ok(block.includes('version: inventoryItem.version'))
  assert.ok(block.includes('inventoryItem.version = updatedItem.version'))
  assert.ok(block.includes("data: { currentStock: { decrement: quantity }, version: { increment: 1 } }"))
  assert.ok(block.includes('PURCHASE_DELETE_INSUFFICIENT_STOCK'))
  assert.ok(block.includes('PURCHASE_DELETE_INVENTORY_MISSING'))
  assert.ok(block.includes('PURCHASE_DELETE_CONCURRENCY_CONFLICT'))
  assert.ok(!block.includes('Math.max(0,'))
})

test('purchase deletion never decrements stock for service purchase lines', () => {
  const serviceGuard = block.indexOf("if (String(item?.saleItemType || '').trim().toUpperCase() === 'SERVICE') continue")
  const quantityRead = block.indexOf('const quantity = Number(item?.qty)')
  assert.ok(serviceGuard >= 0)
  assert.ok(quantityRead > serviceGuard, 'service lines must be skipped before inventory lookup or decrement')
})

test('purchase deletion prefers exact names and only uses a unique HSN fallback', () => {
  const nameMatch = block.indexOf('const exactNameMatch = inventoryRows.find((row) => row.name.trim().toLowerCase() === normalizedItemName)')
  const hsnMatch = block.indexOf('const hsnMatches = item.hsn ? inventoryRows.filter((row) => row.hsnCode === item.hsn) : []')
  assert.ok(block.includes('const normalizedItemName = String(item.name).trim().toLowerCase()'))
  assert.ok(nameMatch >= 0)
  assert.ok(hsnMatch > nameMatch)
  assert.ok(block.includes('exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)'))
})

test('purchase deletion reverses both supplier ledgers', () => {
  assert.ok(block.includes('tx.creditor.update'))
  assert.ok(block.includes('tx.party.update'))
})

test('purchase deletion reverses journal entry and audits in the same transaction', () => {
  assert.ok(block.includes('tx.journalEntry.create'))
  assert.ok(block.includes('tx.auditLog.create'))
  assert.ok(block.includes("action: 'DELETE'"))
  assert.ok(block.includes("triggerAutoBackup(access.tenantId, 'purchase:delete')"))
})

test('purchase deletion reverses supplier balances with tenant-scoped atomic decrements', () => {
  assert.ok(block.includes('tx.creditor.updateMany'))
  assert.ok(block.includes('tx.party.updateMany'))
  assert.ok(block.includes('currentBalance: { decrement: due }'))
  assert.ok(block.includes('tenantId: access.tenantId, isDeleted: false'))
  assert.ok(block.includes('PURCHASE_DELETE_LEDGER_CONFLICT'))
  assert.ok(!block.includes('currentBalance: roundTo2(creditor.currentBalance - due)'))
  assert.ok(!block.includes('currentBalance: roundTo2(party.currentBalance - due)'))
})

 
test('purchase deletion refuses to reduce stock below zero after units have been consumed', () => {
  const deleteBlock = source.slice(source.indexOf("if (action === 'delete')"))
  assert.ok(deleteBlock.includes('currentStock: { equals: inventoryItem.currentStock, gte: quantity }'))
  assert.ok(deleteBlock.includes('latestItem.currentStock < quantity'))
  assert.ok(deleteBlock.includes('PURCHASE_DELETE_STOCK_CONFLICT'))
})


test('purchase deletion maps stock concurrency conflicts to HTTP 409', () => {
  const deleteBlock = source.slice(source.indexOf("if (action === 'delete')"))
  assert.ok(deleteBlock.includes("message.includes('PURCHASE_DELETE_STOCK_CONFLICT:')"))
  assert.ok(deleteBlock.includes("message.includes('PURCHASE_DELETE_INVENTORY_MISSING:') ? 'PURCHASE_DELETE_INVENTORY_MISSING' : 'PURCHASE_DELETE_STOCK_CONFLICT'"))
})


test('purchase creation ignores soft-deleted supplier ledger rows and creates active replacements', () => {
  const createBlock = source.slice(source.indexOf("if (action === 'create')"), source.indexOf("if (action === 'update')"))
  assert.match(createBlock, /tx\.creditor\.findFirst\([\s\S]*?tenantId: access\.tenantId, isDeleted: false/)
  assert.match(createBlock, /tx\.party\.findFirst\([\s\S]*?tenantId: access\.tenantId, isDeleted: false/)
})

test('purchase deletion refuses missing or duplicate active supplier ledgers instead of silently skipping them', () => {
  assert.ok(block.includes('tx.creditor.findMany'))
  assert.ok(block.includes('tx.party.findMany'))
  assert.match(block, /creditors\.length !== 1/)
  assert.match(block, /parties\.length !== 1/)
  assert.ok(block.includes('Active supplier creditor is missing'))
  assert.ok(block.includes('Multiple active supplier creditor rows exist'))
  assert.ok(block.includes('Active supplier party is missing'))
  assert.ok(block.includes('Multiple active supplier party rows exist'))
})
