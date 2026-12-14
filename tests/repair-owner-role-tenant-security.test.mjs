import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('owner-role repair is tenant-scoped and has no subscription side effects', () => {
  const route = readFileSync('src/app/api/repair/route.ts', 'utf8')
  assert.ok(
    route.includes("where: { tenantId: access.tenantId, isOwner: true, role: { not: 'MAIN_ADMIN' } }"),
    'owner-role repair scan must be tenant scoped'
  )
  assert.ok(
    route.includes('where: { id: owner.userId, tenantId: access.tenantId }'),
    'user role mutation must include the authenticated tenant in its unique predicate'
  )
  assert.ok(
    route.includes('where: { id: owner.id, tenantId: access.tenantId, isOwner: true, role: { not: \'MAIN_ADMIN\' } }'),
    'membership mutation must be conditional and tenant scoped'
  )
  assert.ok(
    route.includes('tenantId: access.tenantId,'),
    'repair audit log must use the authorized tenant, not a client-supplied tenant id'
  )
  assert.doesNotMatch(
    route,
    /subscription\.(?:update|updateMany|create|delete)|remainingSeconds|subscriptionSeconds/i,
    'owner-role repair must not readjust subscription balances or statuses'
  )
})
