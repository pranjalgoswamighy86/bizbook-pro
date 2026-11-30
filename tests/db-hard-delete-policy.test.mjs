import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const monitoredFiles = [
  'src/lib/db.ts',
  'src/lib/db-soft-delete.ts',
].map(path => readFileSync(path, 'utf8'))

test('hard-delete monitor narrowly permits only expired RateLimitBucket retention deletes', () => {
  for (const source of monitoredFiles) {
    assert.match(source, /delete\\s\+from\\s+\(\?:"public"\\\.\)\?"ratelimitbucket"\\s\+where\\s\+"resetat"\\s\*</i)
    assert.match(source, /isAllowedRateLimitBucketPrune/)
    assert.match(source, /isLoginAttemptRetentionDelete/)
  }
})

test('hard-delete monitor still flags all other delete operations', () => {
  for (const source of monitoredFiles) {
    assert.match(source, /!isLoginAttemptRetentionDelete && !isAllowedRateLimitBucketPrune/)
  }
})
