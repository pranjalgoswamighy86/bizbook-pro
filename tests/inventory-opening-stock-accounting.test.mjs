import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const api = readFileSync('src/app/api/inventory/route.ts', 'utf8')
const helper = readFileSync('src/lib/inventory-opening-stock-accounting.ts', 'utf8')
const createStart = api.indexOf("if (action === 'create')")
const createEnd = api.indexOf("if (action === 'update')", createStart)
const createBlock = api.slice(createStart, createEnd)

test('manual inventory creation posts opening stock in the same serializable transaction', () => {
  assert.ok(createBlock.includes('await db.$transaction(async (tx) => {'))
  assert.ok(createBlock.includes('await tx.inventoryItem.create({ data: data as any })'))
  assert.ok(createBlock.includes('await postInventoryOpeningStockJE(tx, access.tenantId, access.userId'))
  assert.ok(createBlock.includes('data.value = roundTo2(currentStock * (Number(data.purchasePrice) || 0))'))
  assert.ok(createBlock.indexOf('await tx.inventoryItem.create') < createBlock.indexOf('await postInventoryOpeningStockJE'))
  assert.ok(createBlock.includes("}, { isolationLevel: 'Serializable' })"))
})

test('opening inventory journal debits inventory and credits opening balance equity', () => {
  assert.ok(helper.includes("code: '10400', name: 'Inventory', type: 'Asset'"))
  assert.ok(helper.includes("code: '30400', name: 'Opening Balance Equity', type: 'Equity'"))
  assert.ok(helper.includes('debit: value, credit: 0'))
  assert.ok(helper.includes('debit: 0, credit: value'))
  assert.ok(helper.includes("sourceType: 'OPENING_STOCK'"))
  assert.ok(helper.includes('sourceId: item.id'))
  assert.ok(helper.includes('assertJEBalance(lines'))
})

test('zero-value opening stock does not create a zero-value journal entry', () => {
  assert.ok(helper.includes('if (value <= 0) return'))
})

test('quantity-only opening-stock import behavior is not modified by the manual inventory route helper', () => {
  const imports = readFileSync('src/lib/ai-import-clarification.ts', 'utf8')
  assert.ok(imports.includes('no GL entry'))
  assert.ok(createBlock.includes('This manual-create path is distinct from quantity-only'))
})
