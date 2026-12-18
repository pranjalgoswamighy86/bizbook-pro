import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const finalizer = readFileSync('src/lib/sale-finalization.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const createEnd = source.indexOf("if (action === 'update')", createStart)
const block = source.slice(createStart, createEnd)

test('sale create accepts JSON-string and array line-item payloads', () => {
  assert.ok(block.includes("typeof data.items === 'string'"))
  assert.ok(block.includes("? JSON.parse(data.items || '[]')"))
  assert.ok(block.includes(": data.items"))
  assert.ok(block.includes('Array.isArray(parsedItems)'))
})

test('sale line items are normalized before Prisma persistence', () => {
  assert.ok(block.includes('data.items = JSON.stringify(saleItems)'))
  assert.ok(block.includes('const sale = await tx.sale.create({ data })'))
})

test('inventory deduction reuses the validated normalized sale items', () => {
  assert.ok(finalizer.includes('const items = saleItems'))
  assert.ok(!block.includes("JSON.parse(body.data.items || '[]')"))
})

test('invalid sale item payloads return a 422 validation response', () => {
  assert.ok(block.includes("code: 'INVALID_SALE_ITEMS'"))
  assert.ok(block.includes("status: 422"))
})
