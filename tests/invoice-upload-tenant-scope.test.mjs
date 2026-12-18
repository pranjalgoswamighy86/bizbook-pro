import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/save-invoice-file/route.ts', 'utf8')

test('invoice upload storage directory is derived from the authorized tenant context', () => {
  assert.match(route, /const access = await requireAuthAndTenant\(req, body\.tenantId\)/)
  assert.match(route, /const tenantDirectory = access\.tenantId\.replace\(/)
  assert.doesNotMatch(route, /const tenantDirectory = body\.tenantId\.replace\(/)
})
