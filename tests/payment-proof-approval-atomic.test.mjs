import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('manual payment-proof approval endpoint is permanently retired', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  assert.match(route, /Manual Super Admin payment approval is retired/)
  assert.match(route, /export async function POST\(\)/)
  assert.match(route, /status: 410/)
  assert.match(route, /Manual payment approval is disabled/)
  assert.doesNotMatch(route, /subscriptionQueue\.(update|updateMany|findUnique)/)
  assert.doesNotMatch(route, /recharge\.create|subscription\.upsert|maxUsersAllowed/)
})

test('legacy payment-proof review cannot grant Extra-ID or subscription entitlements', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  assert.doesNotMatch(route, /action === ['"]approve['"]/)
  assert.doesNotMatch(route, /action === ['"]reject['"]/)
  assert.doesNotMatch(route, /Extra ID \(Non-View-Only\)/)
  assert.doesNotMatch(route, /isSystemAdminEmail/)
})

test('legacy Extra-ID UTR/screenshot purchase endpoint is permanently retired', () => {
  const route = readFileSync('src/app/api/subscription/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'add-extra-id')")
  const end = route.indexOf("if (action === 'get-extra-id-info')", start)
  assert.ok(start >= 0 && end > start, 'legacy Extra-ID action should return a clear retired response')
  const purchase = route.slice(start, end)
  assert.match(purchase, /status: 410/)
  assert.match(purchase, /Manual Extra-ID payments are disabled/)
  assert.doesNotMatch(purchase, /utr|screenshot|subscriptionQueue\.create|maxUsersAllowed:/i)
})

test('retired payment-proof review screen is no longer reachable in the app router', () => {
  const page = readFileSync('src/app/app/page.tsx', 'utf8')
  const store = readFileSync('src/store/app-store.ts', 'utf8')
  assert.doesNotMatch(page, /PaymentProofReview|payment-proof-review/)
  assert.doesNotMatch(store, /payment-proof-review/)
})
