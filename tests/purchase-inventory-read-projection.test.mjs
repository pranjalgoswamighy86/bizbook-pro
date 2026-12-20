import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')

test('purchase updates load only the inventory fields required for reconciliation', () => {
  const start = source.indexOf('const updateInventoryCandidates = await tx.inventoryItem.findMany({')
  assert.notEqual(start, -1)
  const end = source.indexOf('\n      })', start)
  assert.notEqual(end, -1)
  const query = source.slice(start, end)
  for (const field of ['id', 'name', 'hsnCode', 'itemType', 'currentStock', 'purchasePrice', 'version']) {
    assert.ok(query.includes(field + ': true'), 'missing selected field: ' + field)
  }
  assert.ok(query.includes('tenantId: access.tenantId'))
  assert.ok(query.includes('isDeleted: false'))
  assert.ok(!query.includes('select: true'))
})

test('purchase update follow-up inventory reads also use minimal projections', () => {
  assert.ok(source.includes('select: { id: true, currentStock: true, purchasePrice: true }'))
})


test('purchase creation projects only fields required for inventory matching and valuation', () => {
  const start = source.indexOf('const allItems = await tx.inventoryItem.findMany({')
  assert.notEqual(start, -1)
  const end = source.indexOf('\n        })', start)
  assert.notEqual(end, -1)
  const query = source.slice(start, end)
  for (const field of ['id', 'name', 'hsnCode', 'itemType', 'currentStock', 'purchasePrice', 'version', 'value', 'category', 'unit', 'mrp']) {
    assert.ok(query.includes(field + ': true'), 'missing selected field: ' + field)
  }
  assert.ok(query.includes('tenantId, isDeleted: false'))
  assert.ok(!query.includes('select: true'))
})
