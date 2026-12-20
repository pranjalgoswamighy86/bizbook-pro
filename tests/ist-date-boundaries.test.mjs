import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseIstDateOnly, istDayWindow, startOfIstDay, istMonthWindow } from '../.test-build/ist-date.js'

test('a date-only report day starts at 00:00 IST (18:30 UTC the previous day)', () => {
  assert.equal(parseIstDateOnly('2026-04-01').toISOString(), '2026-03-31T18:30:00.000Z')
  assert.equal(parseIstDateOnly('2026-02-30'), null)
  assert.equal(parseIstDateOnly('01-04-2026'), null)
})

test('IST day window is exactly 24h and includes early-morning IST sales', () => {
  const { start, end } = istDayWindow('2026-04-01')
  const earlyMorningIst = new Date('2026-04-01T01:00:00+05:30') // 19:30 UTC on 31 March
  assert.ok(earlyMorningIst >= start && earlyMorningIst < end)
  const lateNightIst = new Date('2026-04-01T23:59:59+05:30')
  assert.ok(lateNightIst >= start && lateNightIst < end)
  assert.ok(new Date('2026-04-02T00:00:00+05:30') >= end)
  assert.equal(end - start, 86400000)
})

test('startOfIstDay maps an instant to its IST calendar day', () => {
  assert.equal(startOfIstDay(new Date('2026-04-01T19:00:00Z')).toISOString(), '2026-04-01T18:30:00.000Z')
  assert.equal(startOfIstDay(new Date('2026-04-01T18:29:59Z')).toISOString(), '2026-03-31T18:30:00.000Z')
})

test('IST financial-year month windows are contiguous and independent of server timezone', () => {
  const now = new Date('2026-04-01T00:10:00+05:30') // still 31 March in UTC
  const current = istMonthWindow(now, 0)
  assert.equal(current.start.toISOString(), '2026-03-31T18:30:00.000Z')
  assert.equal(current.end.toISOString(), '2026-04-30T18:30:00.000Z')
  const prev = istMonthWindow(now, 1)
  assert.equal(prev.end.getTime(), current.start.getTime())
})

test('reports route uses IST windows for day-report and the dashboard trend', () => {
  const src = readFileSync('src/app/api/reports/route.ts', 'utf8')
  assert.match(src, /istDayWindow\(date\)/)
  assert.match(src, /istMonthWindow\(now, 5 - index\)/)
  assert.doesNotMatch(src, /const start = new Date\(date\)/)
})
