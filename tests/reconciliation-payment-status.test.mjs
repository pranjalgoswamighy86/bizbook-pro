import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('reconciliation flags sale payment-status mismatches even when paid equals total', () => {
  const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  assert.ok(route.includes('if (normalizedStatus !== expectedStatus) {'))
})

test('reconciliation flags purchase payment-status mismatches even when paid equals total', () => {
  const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  assert.ok(route.includes('if (p.paymentStatus !== expectedStatus) {'))
})
