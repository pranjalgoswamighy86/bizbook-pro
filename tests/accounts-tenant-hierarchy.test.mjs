import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/app/api/accounts/route.ts', 'utf8')

test('chart-of-accounts writes validate parent ownership and prevent hierarchy cycles', () => {
  assert.match(source, /where: \{ id: parentId, tenantId: access\.tenantId \}/)
  assert.match(source, /where: \{ id: data\.parentId, tenantId: access\.tenantId \}/)
  assert.match(source, /This parent would create an account hierarchy cycle/)
  assert.match(source, /where: \{ id, tenantId: access\.tenantId \},\s*data:/)
})

test('chart-of-accounts mutations do not perform an unscoped tenant existence lookup', () => {
  assert.doesNotMatch(source, /db\.tenant\.findUnique/)
  assert.match(source, /db\.account\.deleteMany\(\{ where: \{ id, tenantId: access\.tenantId \} \}\)/)
})
