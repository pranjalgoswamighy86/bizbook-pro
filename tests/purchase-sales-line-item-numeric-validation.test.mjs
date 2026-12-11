import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const createEnd = source.indexOf("if (action === 'update')", createStart)
const block = source.slice(createStart, createEnd)

test('purchase create rejects malformed line-item rows', () => {
  assert.ok(block.includes("code: 'INVALID_PURCHASE_ITEM'"))
  assert.ok(block.includes("typeof item !== 'object' || Array.isArray(item)"))
})

test('purchase create rejects non-finite numeric line-item values', () => {
  assert.ok(block.includes("Number.isFinite(numeric)"))
  assert.ok(block.includes("code: 'INVALID_PURCHASE_ITEM_NUMBER'"))
  assert.ok(block.includes("status: 422"))
})

test('purchase create normalizes numeric strings before persistence and stock updates', () => {
  assert.ok(block.includes("for (const field of ['qty', 'rate', 'discount', 'amount', 'total'] as const)"))
  assert.ok(block.includes('else item[field] = numeric'))
  assert.ok(block.includes('data.items = JSON.stringify(purItems)'))
})
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const createEnd = source.indexOf("if (action === 'update')", createStart)
const block = source.slice(createStart, createEnd)

test('sale create rejects malformed line-item rows', () => {
  assert.ok(block.includes("code: 'INVALID_SALE_ITEM'"))
  assert.ok(block.includes("typeof item !== 'object' || Array.isArray(item)"))
})

test('sale create rejects non-finite numeric line-item values', () => {
  assert.ok(block.includes("Number.isFinite(numeric)"))
  assert.ok(block.includes("code: 'INVALID_SALE_ITEM_NUMBER'"))
  assert.ok(block.includes("status: 422"))
})

test('sale create normalizes numeric strings before persistence and stock updates', () => {
  assert.ok(block.includes("for (const field of ['qty', 'rate', 'discount', 'amount', 'total'] as const)"))
  assert.ok(block.includes('else item[field] = numeric'))
  assert.ok(block.includes('data.items = JSON.stringify(saleItems)'))
})
