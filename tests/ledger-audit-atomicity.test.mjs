import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const journal = readFileSync('src/app/api/journal-entries/route.ts', 'utf8')
const tds = readFileSync('src/app/api/tds/route.ts', 'utf8')

test('manual journal creation writes its audit record inside the journal transaction', () => {
  const start = journal.indexOf("if (action === 'create')")
  const end = journal.indexOf("if (action === 'list')", start)
  const block = journal.slice(start, end)
  assert.match(block, /db\.\$transaction\(async \(tx\)/)
  assert.match(block, /tx\.journalEntry\.create\(/)
  assert.match(block, /tx\.auditLog\.create\(/)
  assert.match(block, /tenantId: access\.tenantId/)
  assert.match(block, /userId: access\.userId/)
  assert.match(block, /entityType: 'JournalEntry'/)
})

test('TDS creation writes an audit record in the same serializable transaction', () => {
  const start = tds.indexOf("if (action === 'create')")
  const end = tds.indexOf("if (action === 'list')", start)
  const block = tds.slice(start, end)
  assert.match(block, /runTdsSerializableTransaction\(db, async \(tx\)/)
  assert.match(block, /tx\.tDSRecord\.create\(/)
  assert.match(block, /tx\.journalEntry\.create|postTdsJournal\(/)
  assert.match(block, /tx\.auditLog\.create\(/)
  assert.match(block, /action: 'CREATE'/)
})

test('TDS edits preserve before-and-after audit details atomically', () => {
  const start = tds.indexOf("if (action === 'update')")
  const end = tds.indexOf("if (action === 'delete')", start)
  const block = tds.slice(start, end)
  assert.match(block, /runTdsSerializableTransaction\(db, async \(tx\)/)
  assert.match(block, /before:\s*\{/)
  assert.match(block, /after:\s*\{/)
  assert.match(block, /tx\.auditLog\.create\(/)
  assert.match(block, /action: 'UPDATE'/)
})

test('TDS deletion records the archived source and reversal in the same transaction', () => {
  const start = tds.indexOf("if (action === 'delete')")
  const end = tds.indexOf("return NextResponse.json\(\{ error: 'Invalid action' \}", start)
  const block = tds.slice(start, end)
  assert.match(block, /runTdsSerializableTransaction\(db, async \(tx\)/)
  assert.match(block, /reverseOriginalTdsJE\(/)
  assert.match(block, /tx\.auditLog\.create\(/)
  assert.match(block, /action: 'DELETE'/)
  assert.match(block, /isDeleted: true/)
})
