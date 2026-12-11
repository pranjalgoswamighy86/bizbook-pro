import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const createEnd = source.indexOf("if (action === 'update')", createStart)
const block = source.slice(createStart, createEnd)

test('purchase create accepts both JSON-string and array item payloads', () => {
  assert.ok(block.includes("typeof data.items === 'string'"))
  assert.ok(block.includes("? JSON.parse(data.items || '[]')"))
  assert.ok(block.includes(": data.items"))
  assert.ok(block.includes('Array.isArray(parsedItems)'))
})

test('purchase items are normalized to the Prisma string field before create', () => {
  assert.ok(block.includes('data.items = JSON.stringify(purItems)'))
  assert.ok(block.includes('const purchase = await tx.purchase.create({ data })'))
})

test('inventory processing reuses the validated normalized purchase items', () => {
  assert.ok(block.includes('const items = purItems'))
  assert.ok(!block.includes("JSON.parse(body.data.items || '[]')"))
})

test('invalid purchase item payloads return a client validation error', () => {
  assert.ok(block.includes("code: 'INVALID_PURCHASE_ITEMS'"))
  assert.ok(block.includes("status: 422"))
})
