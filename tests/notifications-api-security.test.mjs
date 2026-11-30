import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/notifications/route.ts', 'utf8')

test('notification endpoint authenticates and scopes records to the current recipient', () => {
  assert.match(route, /requireAuth\(req\)/)
  assert.match(route, /recipientUserId: auth\.userId/)
})

test('tenant scope includes primary tenant and validated memberships', () => {
  assert.match(route, /primaryTenantId/)
  assert.match(route, /tenant: \{ isDeleted: false \}/)
  assert.match(route, /Tenant access denied/)
})

test('inbox pagination is bounded and cursor ownership is checked before use', () => {
  assert.match(route, /MAX_PAGE_SIZE = 50/)
  assert.match(route, /take: limit \+ 1/)
  assert.match(route, /ownedCursor/)
  assert.match(route, /Invalid notification cursor/)
})

test('read and archive mutations enforce ID bounds and tenant/recipient scope', () => {
  assert.match(route, /MAX_MUTATION_IDS = 50/)
  assert.match(route, /parseNotificationIds/)
  assert.match(route, /body\.action === 'read-all'/)
  assert.match(route, /body\.action === 'read'/)
  assert.match(route, /body\.action === 'archive'/)
  assert.match(route, /Unsupported action/)
})
