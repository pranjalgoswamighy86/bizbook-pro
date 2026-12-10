import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const sales = readFileSync('src/app/api/sales/route.ts', 'utf8')
const purchases = readFileSync('src/app/api/purchases/route.ts', 'utf8')

test('sales and purchases use atomic tenant-scoped subledger balance writes', () => {
  for (const [name, source] of [['sales', sales], ['purchases', purchases]]) {
    assert.doesNotMatch(source, /(?:debtor|creditor|party)\.update\(\{[\s\S]{0,250}?currentBalance: roundTo2\(/,
      name + ' must not use stale read/compute/write balance updates')
    const writes = [...source.matchAll(/(?:debtor|creditor|party)\.updateMany\(/g)]
    assert.ok(writes.length > 0, name + ' must use conditional balance updates')
    for (const match of writes) {
      const block = source.slice(match.index, match.index + 450)
      assert.match(block, /tenantId: access\.tenantId/)
      assert.match(block, /isDeleted: false/)
    }
  }
})

test('purchase supplier address and GST updates do not overwrite existing values with empty input', () => {
  assert.match(purchases, /address: data\.partyAddress \|\| undefined/)
  assert.match(purchases, /gstNumber: data\.partyGst \|\| undefined/)
})
