import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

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

test('retired manual-payment UI components are removed and unreachable', () => {
  assert.equal(existsSync('src/components/app/upi-checkout-modal.tsx'), false)
  assert.equal(existsSync('src/components/modules/payment-proof-review.tsx'), false)
  const appRouter = readFileSync('src/app/app/page.tsx', 'utf8')
  const backupRouter = readFileSync('src/app/bizbook-page-backup.tsx', 'utf8')
  assert.doesNotMatch(appRouter, /UPICheckoutModal|PaymentProofReview|payment-proof-review/)
  assert.doesNotMatch(backupRouter, /UPICheckoutModal|PaymentProofReview|payment-proof-review/)
})
