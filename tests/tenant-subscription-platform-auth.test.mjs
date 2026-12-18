import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/tenants/route.ts', 'utf8')
const subscriptionBlock = route.slice(
  route.indexOf("if (action === 'update-subscription')"),
  route.indexOf("// GET-INFO")
)

test('tenant subscription changes require an allowlisted platform administrator', () => {
  assert.match(subscriptionBlock, /requireAuth\(req\)/)
  assert.match(subscriptionBlock, /isSuperAdminEmail\(auth\.email\)/)
  assert.match(subscriptionBlock, /auth\.user\.role !== 'SUPER_ADMIN'/)
  assert.doesNotMatch(subscriptionBlock, /requireAuthAndRole\(req, body\.tenantId \|\| body\.id, \['MAIN_ADMIN'\]\)/)
})

test('tenant subscription changes validate target and expiry without trusting tenant membership input', () => {
  assert.match(subscriptionBlock, /typeof body\.id === 'string'/)
  assert.match(subscriptionBlock, /typeof body\.plan === 'string'/)
  assert.match(subscriptionBlock, /Number\.isNaN\(planExpires\.getTime\(\)\)/)
  assert.match(subscriptionBlock, /where: \{ id, isDeleted: false \}/)
})

test('tenant plan and audit record commit or roll back together', () => {
  assert.match(subscriptionBlock, /db\.\$transaction\(async \(tx\) =>/)
  assert.match(subscriptionBlock, /tx\.tenant\.update\(/)
  assert.match(subscriptionBlock, /tx\.auditLog\.create\(/)
})
