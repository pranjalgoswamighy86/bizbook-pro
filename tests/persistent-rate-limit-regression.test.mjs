import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:node'

const limiter = readFileSync(new URL('../src/lib/rate-limit-persistent.ts', import.meta.url), 'utf8')
const helpChat = readFileSync(new URL('../src/app/api/help-chat/route.ts', import.meta.url), 'utf8')

test('persistent limiter uses a single atomic PostgreSQL upsert per logical key', () => {
  assert.match(limiter, /INSERT INTO "RateLimitBucket"/)
  assert.match(limiter, /ON CONFLICT \("key"\) DO UPDATE/)
  assert.match(limiter, /RETURNING "count", "resetAt"/)
  assert.doesNotMatch(limiter, /SELECT .*RateLimitBucket[\s\S]*?UPDATE .*RateLimitBucket/)
})

test('persistent limiter resets expired windows and caps stored over-limit counts', () => {
  assert.match(limiter, /"resetAt" <= NOW\(\) THEN 1/)
  assert.match(limiter, /LEAST\("RateLimitBucket"\."count" \+ 1, \$\{config\.maxRequests \+ 1\}\)/)
})

test('database failures fail closed with a service-unavailable decision', () => {
  assert.match(limiter, /catch \(error\)[\s\S]*?return rateLimitStoreUnavailable\(\)/)
})

test('maintenance cleanup cannot change the current rate-limit decision', () => {
  assert.match(limiter, /Cleanup is maintenance only; it must never change the rate-limit decision/)
  assert.match(limiter, /await cleanupExpiredBuckets\(Date\.now\(\)\)[\s\S]*?return decision/)
})

test('Help Chat enforces the shared per-user limit before calling the AI provider', () => {
  const limitCheck = helpChat.indexOf('checkPersistentRateLimit(`chat:${auth.userId}`')
  const providerCall = helpChat.indexOf('streamWithLocalAI(')
  assert.notEqual(limitCheck, -1)
  assert.notEqual(providerCall, -1)
  assert.ok(limitCheck < providerCall)
  assert.match(helpChat, /maxRequests:\s*10/)
  assert.match(helpChat, /windowMs:\s*60 \* 1000/)
  assert.match(helpChat, /status:\s*rl\.statusCode/)
})
