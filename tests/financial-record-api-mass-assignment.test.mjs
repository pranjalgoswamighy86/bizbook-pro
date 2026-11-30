import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

for (const entity of ['receipts', 'payments', 'expenses']) {
  const source = readFileSync(`src/app/api/${entity}/route.ts`, 'utf8')
  test(`${entity} create/update only accept explicitly editable fields`, () => {
    assert.match(source, /const allowedFields = \[/)
    assert.match(source, /Object\.fromEntries\(allowedFields\.filter/)
    assert.doesNotMatch(source, /create\(\{ data: \{ \.\.\.body\.data/)
    assert.doesNotMatch(source, /update\(\{ where: \{ id \}, data \}/)
    assert.match(source, /tenantId: access\.tenantId, isDeleted: false/)
    assert.match(source, /updateResult\.count !== 1/)
  })
}
