import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const schema = readFileSync('prisma/schema.prisma', 'utf8')
const supportRoute = readFileSync('src/app/api/help-tickets/route.ts', 'utf8')
const chatRoute = readFileSync('src/app/api/help-chat/route.ts', 'utf8')
const notificationRoute = readFileSync('src/app/api/notifications/route.ts', 'utf8')

test('notification schema includes tenant-scoped durable notification and reply history', () => {
  assert.match(schema, /model SupportTicketReply/)
  assert.match(schema, /model Notification/)
  assert.match(schema, /@@unique\(\[recipientUserId, dedupeKey\]\)/)
  assert.match(schema, /tenantId\s+String/)
  assert.match(schema, /recipientUserId\s+String/)
})

test('new support tickets persist server-authorized tenant scope', () => {
  assert.match(chatRoute, /tenantId: auth\.tenantId/)
  assert.match(chatRoute, /requireAuthAndTenant\(req, tenantId\)/)
})

test('admin support reply appends history and fanout is tenant membership scoped', () => {
  assert.match(supportRoute, /supportTicketReply\.create/)
  assert.match(supportRoute, /userTenant\.findMany/)
  assert.match(supportRoute, /tenant: \{ isDeleted: false \}/)
  assert.match(supportRoute, /user: \{ isActive: true, isDeleted: false \}/)
  assert.match(supportRoute, /notification\.createMany/)
  assert.match(supportRoute, /skipDuplicates: true/)
  assert.match(supportRoute, /adminResponse: replyBody/)
})

test('notification API requires authentication and scopes inbox to active memberships and recipient', () => {
  assert.match(notificationRoute, /requireAuth\(req\)/)
  assert.match(notificationRoute, /recipientUserId: auth\.userId/)
  assert.match(notificationRoute, /tenant: \{ isDeleted: false \}/)
  assert.match(notificationRoute, /recipientUserId: auth\.userId, tenantId: \{ in: tenantIds \}/)
  assert.match(notificationRoute, /const scopedWhere = \{ recipientUserId: auth\.userId, tenantId: \{ in: tenantIds \}, archivedAt: null \}/)\n  assert.match(notificationRoute, /updateMany\(\{\s*where: \{ \.\.\.scopedWhere, id: \{ in: ids \} \}/)
})
