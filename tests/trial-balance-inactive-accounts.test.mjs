import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Trial Balance includes inactive tenant accounts with historical posted entries', () => {
  const source = readFileSync('src/app/api/ledger/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'trial-balance')")
  assert.ok(start >= 0, 'Trial Balance action should exist')
  const report = source.slice(start)

  assert.match(report, /where: \{ tenantId \}/)
  assert.doesNotMatch(report, /where: \{ tenantId, isActive: true \}/)
  assert.match(report, /entry: dateFilter/)
  assert.match(report, /isPosted: true/)
})
