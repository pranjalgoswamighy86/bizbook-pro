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
