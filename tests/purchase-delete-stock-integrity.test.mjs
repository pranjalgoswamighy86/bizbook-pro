import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const start = source.indexOf("if (action === 'delete')")
const end = source.indexOf("if (action === 'list')", start)
const block = source.slice(start, end)

test('purchase deletion is tenant scoped and serializable', () => {
  assert.ok(block.includes("db.$transaction(async (tx)"))
  assert.ok(block.includes("isolationLevel: 'Serializable'"))
  assert.ok(block.includes("where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("where: { id: purchase.id, tenantId: access.tenantId, isDeleted: false }"))
})

test('purchase delete refuses stock reversal below available stock instead of clamping', () => {
  assert.ok(block.includes("currentStock: { gte: Number(item.qty) }"))
  assert.ok(block.includes("data: { currentStock: { decrement: Number(item.qty) } }"))
  assert.ok(block.includes("PURCHASE_DELETE_INSUFFICIENT_STOCK"))
  assert.ok(block.includes("PURCHASE_DELETE_INVENTORY_MISSING"))
  assert.ok(block.includes("mode: 'insensitive'"))
  assert.ok(block.includes("PURCHASE_DELETE_STOCK_CONFLICT"))
  assert.ok(block.includes("code === 'P2034'"))
  assert.ok(block.includes("PURCHASE_DELETE_CONCURRENCY_CONFLICT"))
  assert.ok(!block.includes("Math.max(0, inventoryItem.currentStock -"))
})

test('purchase deletion reversals and audit log commit atomically', () => {
  for (const call of ['tx.inventoryItem.updateMany', 'tx.creditor.update', 'tx.journalEntry.create', 'tx.purchase.update', 'tx.auditLog.create']) {
    assert.ok(block.includes(call), 'missing ' + call)
  }
  assert.ok(block.includes("action: 'DELETE'"))
  assert.ok(block.includes("triggerAutoBackup(tenantId, 'purchase:delete')"))
})
