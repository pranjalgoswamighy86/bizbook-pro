import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const route = fs.readFileSync('src/app/api/journal-entries/route.ts', 'utf8')
const createStart = route.indexOf("if (action === 'create')")
const listStart = route.indexOf("if (action === 'list')", createStart)
const createBlock = route.slice(createStart, listStart)

test('manual journal API uses the shared exact-paise balance guard before persistence', () => {
  assert.match(createBlock, /assertJEBalance\(normalizedLines, 'Manual journal entry'\)/)
  assert.ok(createBlock.indexOf('assertJEBalance(') < createBlock.indexOf('tx.journalEntry.create('))
  assert.match(createBlock, /JOURNAL_ENTRY_INVALID_BALANCE/)
  assert.doesNotMatch(createBlock, /const tolerance = 0\.01/)
})

test('manual journal API derives ownership and creator from authenticated access', () => {
  assert.match(createBlock, /where: \{ id: \{ in: accountIds \}, tenantId: access\.tenantId \}/)
  assert.match(createBlock, /tenantId: access\.tenantId/)
  assert.match(createBlock, /createdBy: access\.userId/)
  assert.doesNotMatch(createBlock, /createdBy: createdBy/)
})

test('journal listing and reversal queries use the authenticated tenant', () => {
  assert.match(route, /const where: Record<string, unknown> = \{ tenantId: access\.tenantId \}/)
  assert.match(route, /where: \{ id, tenantId: access\.tenantId \}/)
  assert.match(route, /where: \{ id: originalEntry\.sourceId, tenantId: access\.tenantId \}/)
})
