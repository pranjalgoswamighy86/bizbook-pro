import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createTenantNotifications, sanitizeNotificationLink } from '../.test-build/notification-service.js'

function fakeTx(memberIds) {
  const created = []
  const seen = new Set()
  return {
    created,
    userTenant: { findMany: async ({ where }) => where.userId.in.filter((id) => memberIds.includes(id)).map((userId) => ({ userId })) },
    notification: {
      createMany: async ({ data, skipDuplicates }) => {
        assert.equal(skipDuplicates, true)
        let count = 0
        for (const row of data) {
          const key = `${row.recipientUserId}:${row.dedupeKey}`
          if (seen.has(key)) continue
          seen.add(key); created.push(row); count++
        }
        return { count }
      },
    },
  }
}
const input = { tenantId: 't1', recipientUserIds: ['u1', 'u2', 'outsider'], type: 'PRODUCT_UPDATE', title: 'Title', body: 'Body', link: '/', dedupeKey: 'k1' }

test('only current tenant members receive notifications', async () => {
  const tx = fakeTx(['u1', 'u2'])
  const r = await createTenantNotifications(tx, input)
  assert.deepEqual(r, { created: 2, skippedRecipients: 1 })
  assert.ok(tx.created.every((n) => n.tenantId === 't1' && n.recipientUserId !== 'outsider'))
})

test('creation is idempotent per recipient and dedupe key', async () => {
  const tx = fakeTx(['u1', 'u2'])
  await createTenantNotifications(tx, input)
  const again = await createTenantNotifications(tx, input)
  assert.equal(again.created, 0)
  assert.equal(tx.created.length, 2)
})

test('links are in-app only and content is validated and bounded', async () => {
  assert.equal(sanitizeNotificationLink('https://evil.example/x'), null)
  assert.equal(sanitizeNotificationLink('//evil.example'), null)
  assert.equal(sanitizeNotificationLink('javascript:alert(1)'), null)
  assert.equal(sanitizeNotificationLink('/app?tab=notifications'), '/app?tab=notifications')
  const tx = fakeTx(['u1'])
  await assert.rejects(createTenantNotifications(tx, { ...input, type: 'bad type' }), /NOTIFICATION_INVALID_TYPE/)
  await assert.rejects(createTenantNotifications(tx, { ...input, title: ' ' }), /NOTIFICATION_CONTENT_REQUIRED/)
  await createTenantNotifications(tx, { ...input, recipientUserIds: ['u1'], body: 'x'.repeat(5000), link: 'https://evil.example' })
  assert.equal(tx.created[0].body.length, 1200)
  assert.equal(tx.created[0].link, null)
})

test('no route exposes notification creation', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`])
  const routes = walk('src/app').filter((f) => /route\.tsx?$/.test(f))
  for (const f of routes) {
    const src = readFileSync(f, 'utf8')
    if (f.endsWith('help-tickets/route.ts')) continue // platform-admin-only reply notifications
    assert.doesNotMatch(src, /notification\.(create|createMany|upsert)\b/, `${f} must not create notifications`)
  }
})
