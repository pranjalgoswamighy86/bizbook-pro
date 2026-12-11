import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = (name) => readFileSync(`src/app/api/${name}/route.ts`, 'utf8')
const roleGuard = (route, action) => {
  const marker = `if (action === '${action}')`
  const start = route.indexOf(marker)
  assert.notEqual(start, -1, `missing ${action} action`)
  const end = route.indexOf('\n    if (action ===', start + marker.length)
  return route.slice(start, end === -1 ? undefined : end)
}

const cases = [
  ['sales', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['purchases', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['purchases', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['purchases', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['expenses', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['expenses', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['expenses', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['inventory', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['inventory', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['inventory', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['inventory', 'adjust-stock', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['journal-entries', 'create', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['journal-entries', 'reverse', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['batches', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['batches', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['batches', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['price-lists', 'create', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['price-lists', 'update', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['price-lists', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['price-lists', 'set-prices', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['accounts', 'create', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['accounts', 'update', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['accounts', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['payments', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['payments', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['payments', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['receipts', 'create', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['receipts', 'update', ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']],
  ['receipts', 'delete', ['JUNIOR_ADMIN', 'MAIN_ADMIN']],
]

for (const [routeName, action, roles] of cases) {
  test(`${routeName} ${action} is restricted to its authorized tenant roles`, () => {
    const block = roleGuard(source(routeName), action)
    assert.match(block, /requireAuthAndRole\(req, tenantId,/)
    for (const role of roles) assert.match(block, new RegExp(`'${role}'`))
    assert.doesNotMatch(block, /requireAuthAndTenant\(req, tenantId\)/)
  })
}
