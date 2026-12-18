import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const cases = [
  ['src/app/api/ledger/route.ts', 'LEDGER_REQUEST_FAILED'],
  ['src/app/api/accounts/route.ts', 'ACCOUNTS_REQUEST_FAILED'],
  ['src/app/api/ai-import/chat/route.ts', 'LOCAL_IMPORT_CHAT_UNAVAILABLE'],
]

test('ledger, accounts and local import chat do not expose internal exception details', () => {
  for (const [path, code] of cases) {
    const route = readFileSync(path, 'utf8')
    assert.ok(route.includes(code), path + ' must return a stable public error code')
    assert.ok(!route.includes('error?.message'), path + ' must not return an exception message')
    assert.ok(!route.includes('error: message'), path + ' must not return an exception message')
  }
})
