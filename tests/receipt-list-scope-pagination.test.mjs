import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('receipt list always scopes to the authenticated tenant', () => {
  const route = readFileSync('src/app/api/receipts/route.ts', 'utf8')
  assert.match(route, /const where: Record<string, any> = \{ tenantId: access\.tenantId, isDeleted: false \}/)
  assert.doesNotMatch(route, /const where: Record<string, unknown> = \{ tenantId, isDeleted: false \}/)
})

test('receipt list validates one-sided date ranges and positive integer pagination', () => {
  const route = readFileSync('src/app/api/receipts/route.ts', 'utf8')
  assert.match(route, /if \(startDate \|\| endDate\)/)
  assert.match(route, /Invalid receipt date range/)
  assert.match(route, /Number\.isSafeInteger\(page\).*page < 1/s)
  assert.match(route, /Number\.isSafeInteger\(requestedLimit\).*requestedLimit < 1/s)
  assert.match(route, /db\.receipt\.aggregate\(\{ where, _sum: \{ amount: true \} \}\)/)
})
