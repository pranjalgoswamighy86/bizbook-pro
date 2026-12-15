import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/eway-bill/route.ts', 'utf8')

test('E-Way Bill reads and writes recheck tenant ownership and active sale state', () => {
  assert.equal((route.match(/where: \{ id: saleId, tenantId, isDeleted: false \}/g) || []).length, 12)
  assert.match(route, /where: \{ id: saleId, tenantId, isDeleted: false \},\s*select:/)
  const writes = route.split('db.sale.update({').slice(1)
  assert.ok(writes.length >= 6)
  for (const write of writes) {
    const where = write.slice(0, write.indexOf('data:'))
    assert.match(where, /where: \{ id: saleId, tenantId, isDeleted: false \}/)
  }
})
