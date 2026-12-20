import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('attendance manual update only accepts statuses counted by the monthly summary', () => {
  const src = readFileSync('src/app/api/attendance/route.ts', 'utf8')
  assert.match(src, /\['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE', 'HOLIDAY'\]\.includes\(updateData\.status as string\)/)
  assert.match(src, /status must be PRESENT, ABSENT, HALF_DAY, LEAVE or HOLIDAY/)
  for (const s of ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE', 'HOLIDAY']) assert.ok(src.includes(`r.status === '${s}'`))
})
