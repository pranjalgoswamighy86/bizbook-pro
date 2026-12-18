import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('journal entry API does not expose unexpected internal exception details', () => {
  const route = readFileSync('src/app/api/journal-entries/route.ts', 'utf8')
  assert.match(route, /JOURNAL_ENTRY_REQUEST_FAILED/)
  assert.ok(route.includes("The journal entry request could not be completed. Please retry."))
  assert.doesNotMatch(route, /const message = error instanceof Error \? error\.message/)
  assert.doesNotMatch(route, /NextResponse\.json\(\{ error: message \}, \{ status: 500 \}\)/)
})
