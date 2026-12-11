import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/subscription/route.ts', 'utf8')
const ownerScopeStart = route.indexOf('async function getOwnerWalletTenantIds')
const postStart = route.indexOf('export async function POST', ownerScopeStart)
const ownerScope = route.slice(ownerScopeStart, postStart)
const statusStart = route.indexOf("if (action === 'get-status')")
const usageStart = route.indexOf("if (action === 'log-usage')", statusStart)
const usageLogsStart = route.indexOf("if (action === 'usage-logs')", usageStart)
const adminStart = route.indexOf("if (action === 'admin-list-all')", usageLogsStart)
const statusBlock = route.slice(statusStart, usageStart)
const usageBlock = route.slice(usageStart, usageLogsStart)
const usageLogsBlock = route.slice(usageLogsStart, adminStart)

test('shared wallet companies are resolved from the selected business owner', () => {
  assert.ok(ownerScopeStart >= 0 && postStart > ownerScopeStart)
  assert.match(ownerScope, /tenantId, role: 'MAIN_ADMIN', isOwner: true/)
  assert.match(ownerScope, /userId: tenantOwner\.userId/)
  assert.match(ownerScope, /tenant: \{ isDeleted: false \}/)
})

test('free wallet initialization rechecks all owner companies before creating', () => {
  assert.match(statusBlock, /getOwnerWalletTenantIds\(access\.tenantId\)/)
  assert.match(statusBlock, /where: walletTenantFilter/)
  assert.match(statusBlock, /const existing = await tx\.subscription\.findMany\(\{\s*where: walletTenantFilter/)
  assert.match(statusBlock, /tenantId: walletTenantIds\[0\] \|\| access\.tenantId/)
})

test('usage deduction and exhaustion use the same owner company group', () => {
  assert.match(usageBlock, /getOwnerWalletTenantIds\(access\.tenantId\)/)
  assert.match(usageBlock, /for \(const walletTenantId of walletTenantIds\)/)
  assert.match(usageBlock, /tenantId: walletTenantId/)
  assert.doesNotMatch(usageBlock, /userId: access\.userId, role: 'MAIN_ADMIN', isOwner: true/)
})

test('usage history includes every wallet owned by the selected business owner', () => {
  assert.match(usageLogsBlock, /getOwnerWalletTenantIds\(access\.tenantId\)/)
  assert.match(usageLogsBlock, /subscriptionId: \{ in: subscriptionIds \}/)
})
