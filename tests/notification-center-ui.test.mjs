import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const center = readFileSync('src/components/app/notification-center.tsx', 'utf8')
const header = readFileSync('src/components/app/top-branding-bar.tsx', 'utf8')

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

test('notification center is reachable from the global header on desktop and mobile', () => {
  assert.ok(header.includes("import { NotificationCenterButton } from '@/components/app/notification-center'"))
  assert.ok(header.includes('<NotificationCenterButton compact />'))
  assert.match(center, /compact \? 'relative inline-flex h-9 w-9/)
})


test('compact notification control is icon-only in the constrained global header', () => {
  assert.ok(center.includes('!collapsed && !compact'))
  assert.ok(header.includes('min-w-0 flex-1 items-center'))
  assert.ok(header.includes('min-w-0 shrink-0 items-center'))
  assert.ok(header.includes('w-9 shrink-0 gap-1.5 px-0 sm:w-auto'))
  assert.ok(header.includes('hidden sm:inline text-[9px]'))
  assert.ok(header.includes('max-w-[52px] truncate'))
})
