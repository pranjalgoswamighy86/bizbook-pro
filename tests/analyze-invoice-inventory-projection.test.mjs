import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')

test('AI invoice auto-save reads only the inventory fields used for matching and valuation', () => {
  const start = source.indexOf('const allItems = await tx.inventoryItem.findMany({')
  assert.notEqual(start, -1)
  const end = source.indexOf('\n          })', start)
  assert.notEqual(end, -1)
  const query = source.slice(start, end)
  for (const field of ['id', 'name', 'hsnCode', 'itemType', 'currentStock', 'purchasePrice', 'category', 'unit', 'mrp', 'value']) {
    assert.ok(query.includes(field + ': true'), 'missing selected field: ' + field)
  }
  assert.ok(query.includes('tenantId: authorizedTenantId'))
  assert.ok(query.includes('isDeleted: false'))
  assert.ok(!query.includes('include:'))
})
