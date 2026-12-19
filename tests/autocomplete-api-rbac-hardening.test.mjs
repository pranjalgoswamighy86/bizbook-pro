import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/autocomplete/route.ts', 'utf8')

test('autocomplete writes require a tenant write-capable role', () => {
  assert.match(route, /action === 'save' \|\| action === 'save-batch'[\s\S]*?requireTenantRole\(auth\.userId, auth\.tenantId, \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
})

test('autocomplete queries and writes use the authenticated tenant context', () => {
  assert.match(route, /const where: any = \{ tenantId: auth\.tenantId, fieldType \}/)
  assert.match(route, /tenantId: auth\.tenantId, fieldType, value: cleanValue/)
  assert.match(route, /where: \{ tenantId: auth\.tenantId, fieldType \}/)
  assert.doesNotMatch(route, /where: \{ tenantId, fieldType \}/)
})

test('autocomplete writes use atomic upserts and bounded inputs', () => {
  assert.equal((route.match(/db\.autocompleteIndex\.upsert\(/g) || []).length, 2)
  assert.match(route, /cleanValue\.length > 500/)
  assert.match(route, /entries\.length > 250/)
  assert.match(route, /Number\.isFinite\(requestedLimit\)[\s\S]*?Math\.min\(50/)
  assert.match(route, /mode: 'insensitive'/)
})

test('autocomplete accepts only object request bodies and constrained field names', () => {
  assert.match(route, /Request body must be a JSON object/)
  assert.match(route, /\^\[a-zA-Z0-9_-\]\{1,64\}\$/)
})
