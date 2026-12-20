import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// pg_advisory_xact_lock returns a void column; Prisma $queryRaw cannot deserialize it
// (P2010), which made registration verification fail with a 500. $executeRaw is required.
for (const file of ['src/app/api/auth/route.ts', 'src/app/api/subscription/route.ts']) {
  test(`${file} takes the advisory lock with $executeRaw`, () => {
    const src = readFileSync(file, 'utf8')
    assert.match(src, /\$executeRaw`SELECT pg_advisory_xact_lock\(/)
    assert.doesNotMatch(src, /\$queryRaw`SELECT pg_advisory_xact_lock/)
  })
}
