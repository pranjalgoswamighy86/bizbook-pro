import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/journal-entries/route.ts', 'utf8')
const start = route.indexOf("if (action === 'reverse')")
const end = route.indexOf('// Legacy auto-post handlers accepted', start)
const block = route.slice(start, end)

test('journal reversal reads the original entry inside the tenant-scoped transaction', () => {
  assert.match(block, /db\.\$transaction\(async \(tx\)/)
  assert.match(block, /where: \{ id, tenantId: access\.tenantId \}/)
  assert.doesNotMatch(block, /db\.journalEntry\.findUnique/)
})

test('journal reversal refuses unposted, empty, negative, non-finite and dual-sided lines', () => {
  assert.match(block, /if \(!originalEntry\.isPosted\)/)
  assert.match(block, /originalEntry\.lines\.length < 2/)
  assert.match(block, /!Number\.isFinite\(debit\)/)
  assert.match(block, /debit < 0 \|\| credit < 0/)
  assert.match(block, /debit > 0 && credit > 0/)
})

test('journal reversal validates the source and reversal with the shared balance assertion', () => {
  assert.match(block, /assertJEBalance\(originalLines/)
  assert.match(block, /assertJEBalance\(reversalLines/)
  assert.match(block, /JOURNAL_ENTRY_UNBALANCED/)
})

test('journal reversal is idempotent and recognizes legacy reversal entries', () => {
  assert.match(block, /sourceType: 'MANUAL', sourceId: originalEntry\.id/)
  assert.match(block, /reference: \{ in: \[legacyReference/)
  assert.match(block, /alreadyReversed: true/)
  assert.match(block, /sourceId: originalEntry\.id,/)
  assert.match(block, /reference: `REVERSAL-\$\{originalEntry\.id\}`/)
})

test('journal reversal uses serializable isolation and reports retry conflicts', () => {
  assert.match(block, /isolationLevel: 'Serializable'/)
  assert.match(route, /error\.code === 'P2034'/)
  assert.match(route, /JOURNAL_REVERSAL_CONFLICT/)
  assert.match(route, /status: 409/)
})

test('reversal audit identity comes from the authenticated session, not the request body', () => {
  assert.match(block, /createdBy: access\.userId/)
  assert.doesNotMatch(block, /const \{ id, reason, createdBy \} = body/)
})


test('journal reversal records an audit event in the same transaction', () => {
  assert.match(block, /tx\.auditLog\.create\(/)
  assert.match(block, /entityType: 'JournalEntry'/)
  assert.match(block, /reversalOf: originalEntry\.id/)
  assert.match(block, /alreadyReversed: false/)
})
