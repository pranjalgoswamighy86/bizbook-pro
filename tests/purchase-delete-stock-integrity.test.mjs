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
  assert.ok(block.includes("currentStock: { gte: quantity }"))
  assert.ok(block.includes("data: { currentStock: { decrement: quantity } }"))
  assert.ok(block.includes('PURCHASE_DELETE_INSUFFICIENT_STOCK'))
  assert.ok(block.includes('PURCHASE_DELETE_INVENTORY_MISSING'))
  assert.ok(block.includes('PURCHASE_DELETE_CONCURRENCY_CONFLICT'))
  assert.ok(!block.includes('Math.max(0,'))
})

test('purchase deletion prefers exact normalized item names before HSN fallback', () => {
  const nameMatch = block.indexOf('inventoryRows.find((row) => row.name.trim().toLowerCase() === normalizedItemName)')
  const hsnFallback = block.indexOf('hsnMatches.length === 1 ? hsnMatches[0] : undefined')
  assert.ok(block.includes('const normalizedItemName = String(item.name).trim().toLowerCase()'))
  assert.ok(block.includes('const hsnMatches = item.hsn ? inventoryRows.filter((row) => row.hsnCode === item.hsn) : []'))
  assert.ok(nameMatch >= 0)
  assert.ok(hsnFallback > nameMatch)
  assert.ok(block.includes('exactNameMatch ??'))
})

test('purchase deletion reverses both supplier ledgers', () => {
  assert.ok(block.includes('tx.creditor.update'))
  assert.ok(block.includes('tx.party.update'))
})

test('purchase deletion reverses journal entry and audits in the same transaction', () => {
  assert.ok(block.includes('tx.journalEntry.create'))
  assert.ok(block.includes('tx.auditLog.create'))
  assert.ok(block.includes("action: 'DELETE'"))
  assert.ok(block.includes("triggerAutoBackup(tenantId, 'purchase:delete')"))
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
