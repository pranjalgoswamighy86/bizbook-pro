import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')

test('AI invoice auto-save matches exact product names before using HSN fallback', () => {
  assert.ok(route.includes("where: { tenantId: authorizedTenantId, isDeleted: false }"))
  assert.ok(route.includes('const exactNameMatches = allItems.filter'))
  assert.ok(route.includes('const hsnMatches = allItems.filter'))
  assert.ok(route.includes('hsnMatches.length > 1'))
  assert.ok(route.includes('AI_INVOICE_INVENTORY_AMBIGUOUS'))
  assert.ok(!route.includes("i.name.toLowerCase() === item.name.toLowerCase() ||"))
})

test('AI invoice stock updates are tenant-scoped compare-and-swap operations', () => {
  assert.ok(route.includes('tx.inventoryItem.updateMany('))
  assert.ok(route.includes('currentStock: existingItem.currentStock'))
  assert.ok(route.includes('currentStock: { increment: item.qty }'))
  assert.ok(route.includes('AI_INVOICE_STOCK_CONFLICT'))
  assert.ok(route.includes('stockUpdate.count !== 1'))
})

test('AI invoice supplier subledger increments are atomic and tenant-scoped', () => {
  assert.ok(route.includes('tx.creditor.updateMany('))
  assert.ok(route.includes('tx.party.updateMany('))
  assert.ok(route.includes('currentBalance: { increment: normalizedTotalAmount }'))
  assert.ok(route.includes('tenantId: authorizedTenantId, isDeleted: false'))
  assert.ok(route.includes('AI_INVOICE_LEDGER_CONFLICT'))
  assert.ok(!route.includes('roundTo2(existingCreditor.currentBalance + normalizedTotalAmount)'))
  assert.ok(!route.includes('roundTo2(existingParty.currentBalance + normalizedTotalAmount)'))
})
