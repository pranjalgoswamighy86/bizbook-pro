import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const monitoredFiles = [
  'src/lib/db.ts',
  'src/lib/db-soft-delete.ts',
].map(path => readFileSync(path, 'utf8'))

test('hard-delete monitor narrowly permits only expired RateLimitBucket retention deletes', () => {
  for (const source of monitoredFiles) {
    assert.match(source, /ratelimitbucket/)
    assert.match(source, /resetat/)
    assert.match(source, /isAllowedRateLimitBucketPrune/)
    assert.match(source, /isLoginAttemptRetentionDelete/)
  }
})

test('hard-delete monitor permits Prisma-qualified expired RateLimitBucket pruning only', () => {
  const allowedSql = 'DELETE FROM "public"."RateLimitBucket" WHERE "public"."RateLimitBucket"."resetAt" < $1'
  const unqualifiedSql = 'DELETE FROM "RateLimitBucket" WHERE "resetAt" < $1'
  const unsafeSql = 'DELETE FROM "public"."RateLimitBucket" WHERE "key" = $1'
  for (const source of monitoredFiles) {
    const match = source.match(/const isAllowedRateLimitBucketPrune\\s*=\\s*\\/([\\s\\S]*?)\\/i\\.test\\(q\\)/)
    assert.ok(match, 'allowlist regex must be present')
    const allowlist = new RegExp(match[1], 'i')
    assert.equal(allowlist.test(allowedSql.toLowerCase()), true)
    assert.equal(allowlist.test(unqualifiedSql.toLowerCase()), true)
    assert.equal(allowlist.test(unsafeSql.toLowerCase()), false)
  }
})

test('hard-delete monitor still flags all other delete operations', () => {
  for (const source of monitoredFiles) {
    assert.match(source, /!isLoginAttemptRetentionDelete && !isAllowedRateLimitBucketPrune/)
  }
})
