import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const center = readFileSync('src/components/app/notification-center.tsx', 'utf8')
const sidebar = readFileSync('src/components/app/sidebar.tsx', 'utf8')

test('notification center loads only the selected authenticated tenant inbox', () => {
  assert.match(center, /useAppStore\(\(state\) => state\.tenant\?\.id\)/)
  assert.match(center, /authFetch\(\`\/api\/notifications\?/)
  assert.match(center, /tenantId, limit: '30'/)
})

test('notification center supports read, read-all, archive, and paginated history', () => {
  assert.match(center, /'read' \| 'read-all' \| 'archive'/)
  assert.match(center, /notificationIds/)
  assert.match(center, /Load older notifications/)
  assert.match(center, /cursorOverride: string \| null = null/)
  assert.match(center, /loadNotifications\(true, nextCursor\)/)
  assert.match(center, /\}, \[tenantId\]\)/
  assert.match(center, /nextCursor/)
  assert.match(center, /item\.link\?\.startsWith\('\/'\) && !item\.link\.startsWith\('\/\/'\)/)
})

test('notification center refreshes while open and avoids background polling', () => {
  assert.match(center, /setInterval\(refresh, 60000\)/)
  assert.match(center, /document\.visibilityState === 'visible'/)
  assert.match(center, /clearInterval\(timer\)/)
})

test('notification center is reachable from the main application sidebar', () => {
  assert.match(sidebar, /NotificationCenterButton/)
  assert.match(sidebar, /<NotificationCenterButton \/>/)
})
