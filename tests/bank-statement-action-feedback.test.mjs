import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/modules/bank-statement.tsx', 'utf8')

test('bank transaction save reports server and network failures and prevents duplicate submits', () => {
  const handler = source.slice(source.indexOf('const handleSave'), source.indexOf('const handleDelete'))
  assert.match(handler, /if \(!tenant \|\| saving\) return/)
  assert.match(handler, /if \(!res\.ok\)/)
  assert.match(handler, /Unable to save transaction/)
  assert.match(handler, /finally\s*\{\s*setSaving\(false\)/)
  assert.match(source, /onClick=\{handleSave\} disabled=\{saving\}/)
})

test('bank transaction archive never reports success when the API request fails', () => {
  const handler = source.slice(source.indexOf('const handleDelete'), source.indexOf('const handleMatchTransaction'))
  assert.match(handler, /if \(!tenant\)/)
  assert.match(handler, /if \(!res\.ok\)/)
  assert.match(handler, /Unable to archive transaction/)
  assert.match(handler, /finally\s*\{\s*setDeletingId\(null\)/)
  assert.match(source, /disabled=\{deletingId === t\.id\}/)
})

test('bank transaction matching surfaces request failures and always clears loading state', () => {
  const handler = source.slice(source.indexOf('const handleMatchTransaction'), source.indexOf('const handleReconcile'))
  assert.match(handler, /Unable to match transaction/)
  assert.match(handler, /finally\s*\{\s*setMatchLoading\(false\)/)
  assert.match(handler, /setMatches\(\[\]\)/)
})

test('bank mutations carry the selected tenant required by server authorization', () => {
  assert.match(source, /action: 'update', tenantId: tenant\.id/)
  assert.match(source, /action: 'delete', tenantId: tenant\.id/)
  const reconcile = source.slice(source.indexOf('const handleReconcile'), source.indexOf('const totalDeposits'))
  assert.match(reconcile, /tenantId: tenant\.id/)
})
