import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('legacy UPI checkout endpoint is permanently retired', () => {
  const route = readFileSync('src/app/api/upi-checkout/route.ts', 'utf8')
  assert.match(route, /Legacy UPI checkout is retired/)
  assert.match(route, /export async function POST\(\)/)
  assert.match(route, /status: 410/)
  assert.match(route, /UPI\/manual checkout is no longer supported/)
})

test('legacy UPI route cannot verify payments or grant entitlements', () => {
  const route = readFileSync('src/app/api/upi-checkout/route.ts', 'utf8')
  assert.doesNotMatch(route, /action === ['"]check-status['"]/)
  assert.doesNotMatch(route, /action === ['"]verify-payment['"]/)
  assert.doesNotMatch(route, /admin-override-verify/)
  assert.doesNotMatch(route, /subscriptionQueue\.(create|update|updateMany)/)
  assert.doesNotMatch(route, /recharge\.create|subscription\.upsert|maxUsersAllowed/)
})
