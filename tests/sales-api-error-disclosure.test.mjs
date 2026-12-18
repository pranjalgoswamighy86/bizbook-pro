import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/sales/route.ts', 'utf8')

test('sales API never returns raw exception messages or stack traces', () => {
  assert.ok(route.includes("code: 'SALE_REQUEST_FAILED'"))
  assert.ok(route.includes('Unable to process the sale request'))
  assert.ok(!route.includes('stack: error?.stack'))
  assert.ok(!route.includes('details: error.message'))
  assert.ok(!route.includes("details: error.message.replace('CRITICAL_BLOCK_422:"))
})
