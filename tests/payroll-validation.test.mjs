import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePayrollDate } from '../.test-build/payroll-validation.js'

test('payroll date parser accepts strict ISO date and date-time values', () => {
  assert.equal(parsePayrollDate('2026-12-18')?.toISOString(), '2026-12-18T00:00:00.000Z')
  assert.equal(parsePayrollDate('2026-12-18T12:30:00.000Z')?.toISOString(), '2026-12-18T12:30:00.000Z')
  assert.equal(parsePayrollDate('2026-12-18T18:00:00+05:30')?.toISOString(), '2026-12-18T12:30:00.000Z')
})

test('payroll date parser rejects invalid, non-ISO, and impossible calendar dates', () => {
  assert.equal(parsePayrollDate('not-a-date'), null)
  assert.equal(parsePayrollDate('18/12/2026'), null)
  assert.equal(parsePayrollDate('2026-02-30'), null)
  assert.equal(parsePayrollDate('2026-13-01'), null)
  assert.equal(parsePayrollDate(1766016000000), null)
})

test('missing payroll dates retain default-to-now behavior', () => {
  const now = new Date('2026-12-18T10:00:00.000Z')
  assert.equal(parsePayrollDate(undefined, now)?.toISOString(), now.toISOString())
  assert.equal(parsePayrollDate('', now)?.toISOString(), now.toISOString())
})
