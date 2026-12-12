import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const helper = readFileSync('src/lib/stock-line-validation.ts', 'utf8')
const purchase = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const sales = readFileSync('src/app/api/sales/route.ts', 'utf8')

test('stock-tracked transaction lines require a non-empty name and positive finite quantity', () => {
  assert.ok(helper.includes("kind === 'SERVICE'"))
  assert.ok(helper.includes("reason: 'missing-name'"))
  assert.ok(helper.includes("reason: 'invalid-quantity'"))
  assert.ok(helper.includes('!Number.isFinite(quantity) || quantity <= 0'))
})

test('service exemption uses the same document-line field as transaction handlers', () => {
  assert.ok(helper.includes("String(line.saleItemType ?? '')"))
  assert.ok(!helper.includes('line.itemType'))
  assert.ok(purchase.includes("item.saleItemType === 'SERVICE'"))
  assert.ok(sales.includes("item.saleItemType === 'SERVICE'"))
})

test('purchase creation rejects goods lines that would otherwise skip inventory receipt', () => {
  assert.ok(purchase.includes('findInvalidStockTrackedLines(purItems)'))
  assert.ok(purchase.includes("code: 'INVALID_PURCHASE_STOCK_QUANTITY'"))
})

test('sales creation rejects goods lines that would otherwise skip inventory deduction', () => {
  assert.ok(sales.includes('findInvalidStockTrackedLines(saleItems)'))
  assert.ok(sales.includes("code: 'INVALID_SALE_STOCK_QUANTITY'"))
})

test('service lines remain exempt from physical stock quantity validation', () => {
  assert.ok(helper.includes("if (kind === 'SERVICE') continue"))
})

test('purchase edits reject invalid goods quantities before reversing or reposting stock', () => {
  const updateStart = purchase.indexOf("if (action === 'update')")
  const deleteStart = purchase.indexOf("if (action === 'delete')", updateStart)
  const updateBlock = purchase.slice(updateStart, deleteStart)
  assert.ok(updateBlock.includes('findInvalidStockTrackedLines(parsedItems)'))
  assert.ok(updateBlock.includes("code: 'INVALID_PURCHASE_STOCK_QUANTITY'"))
})
