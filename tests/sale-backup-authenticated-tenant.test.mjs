import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')

for (const action of ['create', 'update', 'delete', 'confirm']) {
  test(`sale:${action} backup trigger uses the authenticated tenant`, () => {
    assert.ok(source.includes(`triggerAutoBackup(access.tenantId, 'sale:${action}')`))
    assert.ok(!source.includes(`triggerAutoBackup(tenantId, 'sale:${action}')`))
  })
}
