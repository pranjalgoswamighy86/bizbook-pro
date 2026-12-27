import test from 'node:test'
import assert from 'node:assert/strict'
import { computePayroll } from '../.test-build/payroll-calculation.js'

const base = { monthlySalary: 30000, daysInMonth: 30, attendance: { present: 26, halfDay: 0, paidLeave: 0, holidayOrWeekOff: 4, absent: 0 } }

test('full attendance pays the full monthly salary', () => {
  const r = computePayroll(base)
  assert.equal(r.payableDays, 30)
  assert.equal(r.basicEarned, 30000)
  assert.equal(r.netPay, 30000)
})

test('half days count as 0.5 and absences are unpaid', () => {
  const r = computePayroll({ ...base, attendance: { present: 20, halfDay: 4, paidLeave: 1, holidayOrWeekOff: 4, absent: 1 } })
  assert.equal(r.payableDays, 27)
  assert.equal(r.basicEarned, 27000)
})

test('overtime is paid at the configured multiple of the hourly rate', () => {
  const r = computePayroll({ ...base, overtimeHours: 10 })
  // 30000/30/8 = 125 per hour; x2 x10 = 2500
  assert.equal(r.overtimePay, 2500)
  assert.equal(r.gross, 32500)
})

test('statutory flags: PF capped at the wage ceiling, ESI only at or below the gross ceiling', () => {
  const r = computePayroll({ ...base, pfApplicable: true, esiApplicable: true })
  assert.equal(r.pfEmployee, 1800) // 12% of the 15,000 ceiling
  assert.equal(r.esiEmployee, 0) // 30,000 gross is above the ESI ceiling
  const low = computePayroll({ monthlySalary: 18000, daysInMonth: 30, attendance: base.attendance, pfApplicable: true, esiApplicable: true })
  assert.equal(low.pfEmployee, 1800)
  assert.equal(low.esiEmployee, 135)
  assert.equal(low.esiEmployer, 585)
  const none = computePayroll(base)
  assert.equal(none.pfEmployee + none.esiEmployee, 0)
})

test('advance recovery is limited to the balance and never makes net pay negative', () => {
  const r = computePayroll({ ...base, advanceOutstanding: 5000, advanceInstalment: 2000 })
  assert.equal(r.advanceRecovered, 2000)
  assert.equal(r.advanceRemaining, 3000)
  assert.equal(r.netPay, 28000)
  const small = computePayroll({ ...base, advanceOutstanding: 500, advanceInstalment: 2000 })
  assert.equal(small.advanceRecovered, 500)
  assert.equal(small.advanceRemaining, 0)
  const poor = computePayroll({ monthlySalary: 3000, daysInMonth: 30, attendance: { present: 1, halfDay: 0, paidLeave: 0, holidayOrWeekOff: 0, absent: 29 }, advanceOutstanding: 9000, advanceInstalment: 9000 })
  assert.ok(poor.netPay >= 0)
})

test('invalid inputs are rejected', () => {
  assert.throws(() => computePayroll({ ...base, monthlySalary: -1 }), /PAYROLL_INVALID_SALARY/)
  assert.throws(() => computePayroll({ ...base, overtimeHours: Number.NaN }), /PAYROLL_INVALID_OVERTIME/)
  assert.throws(() => computePayroll({ ...base, daysInMonth: 45 }), /PAYROLL_INVALID_DAYS/)
  assert.throws(() => computePayroll({ ...base, attendance: { ...base.attendance, present: 31 } }), /PAYABLE_DAYS_EXCEED/)
  assert.throws(() => computePayroll({ ...base, attendance: { ...base.attendance, absent: 31 } }), /ATTENDANCE_DAYS_EXCEED/)
  assert.throws(() => computePayroll({ ...base, policy: { standardHoursPerDay: 0 } }), /INVALID_POLICY_STANDARDHOURSPERDAY/)
  assert.throws(() => computePayroll({ ...base, policy: { pfEmployeeRate: 1.2 } }), /INVALID_POLICY_PFEMPLOYEERATE/)
  assert.throws(() => computePayroll({ ...base, attendance: { ...base.attendance, present: 1.5 } }), /INVALID_ATTENDANCE_PRESENT/)
  assert.throws(() => computePayroll({ ...base, attendance: undefined }), /PAYROLL_INVALID_ATTENDANCE/)
})

test('payroll uses consistent decimal rounding for half-paise amounts', () => {
  const result = computePayroll({ ...base, monthlySalary: 10.075 })
  assert.equal(result.basicEarned, 10.08)
  assert.equal(result.netPay, 10.08)
})

test('invalid deduction policies cannot produce negative net pay', () => {
  assert.throws(() => computePayroll({
    ...base, monthlySalary: 1000, pfApplicable: true, esiApplicable: true,
    policy: { pfEmployeeRate: 1, esiEmployeeRate: 1 },
  }), /PAYROLL_DEDUCTIONS_EXCEED_GROSS/)
})
