import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const center = readFileSync('src/components/app/notification-center.tsx', 'utf8')
const sidebar = readFileSync('src/components/app/sidebar.tsx', 'utf8')

test('notification center loads only the selected authenticated tenant inbox', () => {
  assert.ok(center.includes('useAppStore((state) => state.tenant?.id)'))
  assert.ok(center.includes('authFetch(`/api/notifications?'))
  assert.ok(center.includes("tenantId, limit: '30'"))
})

test('notification center supports read, read-all, archive, and paginated history', () => {
  assert.ok(center.includes("'read' | 'read-all' | 'archive'"))
  assert.ok(center.includes('notificationIds'))
  assert.ok(center.includes('Load older notifications'))
  assert.ok(center.includes('cursorOverride: string | null = null'))
  assert.ok(center.includes('loadNotifications(true, nextCursor)'))
  assert.ok(center.includes('}, [tenantId])'))
  assert.ok(center.includes('nextCursor'))
  assert.ok(center.includes("item.link?.startsWith('/') && !item.link.startsWith('//')"))
})

test('notification center refreshes while open and avoids background polling', () => {
  assert.ok(center.includes('setInterval(refresh, 60000)'))
  assert.ok(center.includes("document.visibilityState === 'visible'"))
  assert.ok(center.includes('clearInterval(timer)'))
})

test('notification center is reachable from the main application sidebar', () => {
  assert.ok(sidebar.includes('NotificationCenterButton'))
  assert.ok(sidebar.includes('<NotificationCenterButton') && sidebar.includes('/>'))
})

test('notification bell is rendered in the desktop sidebar, including collapsed mode', () => {
  assert.ok(sidebar.includes('<NotificationCenterButton collapsed={!sidebarOpen} />'))
  assert.ok(center.includes('collapsed = false'))
  assert.ok(center.includes("collapsed ? 'justify-center px-2' : 'justify-start px-3'"))
  assert.ok(center.includes("title={collapsed ? 'Notifications' : undefined}"))
})
