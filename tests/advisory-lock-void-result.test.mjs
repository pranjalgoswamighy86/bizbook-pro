import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Return an integer from the lock CTE so Prisma can deserialize the tagged query.
for (const file of ['src/app/api/auth/route.ts', 'src/app/api/subscription/route.ts', 'src/app/api/tenants/route.ts']) {
  test(`${file} takes the advisory lock with a typed query result`, () => {
    const src = readFileSync(file, 'utf8')
    assert.match(src, /\$queryRaw`WITH lock_guard AS MATERIALIZED \(SELECT pg_advisory_xact_lock\(/)
    assert.match(src, /SELECT 1::int AS locked FROM lock_guard/)
    assert.doesNotMatch(src, /\$queryRaw`SELECT pg_advisory_xact_lock/)
  })
}
