import { roundTo2 as r2 } from './gst-utils'

// Pure monthly payroll calculation. Amounts are rounded to paise at each
// component. Statutory ceilings and rates are configuration, passed in or
// defaulted below; confirm against current EPFO/ESIC notifications before
// relying on them for filings.

export const DEFAULT_PAYROLL_POLICY = {
  /** Overtime rate multiple of the ordinary hourly rate. Configurable per tenant. */
  overtimeMultiplier: 2,
  standardHoursPerDay: 8,
  /** Provident fund: employee share on wages up to the statutory ceiling. */
  pfEmployeeRate: 0.12,
  pfWageCeiling: 15000,
  /** State insurance: applies when monthly gross does not exceed the ceiling. */
  esiEmployeeRate: 0.0075,
  esiEmployerRate: 0.0325,
  esiGrossCeiling: 21000,
} as const

export type AttendanceCounts = {
  present: number
  halfDay: number
  paidLeave: number
  /** Public holidays and weekly offs: paid for monthly-salaried staff. */
  holidayOrWeekOff: number
  absent: number
}

export type PayrollInput = {
  monthlySalary: number
  daysInMonth: number
  attendance: AttendanceCounts
  /** Hours worked beyond the standard day, summed over the month. */
  overtimeHours?: number
  pfApplicable?: boolean
  esiApplicable?: boolean
  /** Outstanding advance/loan balance before this month. */
  advanceOutstanding?: number
  /** Instalment the employer has agreed to recover this month. */
  advanceInstalment?: number
  policy?: Partial<typeof DEFAULT_PAYROLL_POLICY>
}

export type PayrollResult = {
  payableDays: number
  basicEarned: number
  overtimeHours: number
  overtimePay: number
  gross: number
  pfEmployee: number
  esiEmployee: number
  esiEmployer: number
  advanceRecovered: number
  advanceRemaining: number
  netPay: number
}

const nonNeg = (v: unknown, field: string): number => {
  const n = Number(v ?? 0)
  if (!Number.isFinite(n) || n < 0) throw new Error(`PAYROLL_INVALID_${field.toUpperCase()}`)
  return n
}

export function computePayroll(input: PayrollInput): PayrollResult {
  const p = { ...DEFAULT_PAYROLL_POLICY, ...(input.policy || {}) }
  const salary = nonNeg(input.monthlySalary, 'salary')
  const days = nonNeg(input.daysInMonth, 'days')
  if (!Number.isInteger(days) || days < 28 || days > 31) throw new Error('PAYROLL_INVALID_DAYS')
  if (!input || !input.attendance || typeof input.attendance !== 'object') {
    throw new Error('PAYROLL_INVALID_ATTENDANCE')
  }
  const a = input.attendance
  const present = nonNeg(a.present, 'present')
  const halfDay = nonNeg(a.halfDay, 'halfday')
  const paidLeave = nonNeg(a.paidLeave, 'leave')
  const holidayOrWeekOff = nonNeg(a.holidayOrWeekOff, 'holiday')
  const absent = nonNeg(a.absent, 'absent')
  const payableDays = present + 0.5 * halfDay + paidLeave + holidayOrWeekOff
  const recordedDays = present + halfDay + paidLeave + holidayOrWeekOff + absent
  for (const [field, count] of Object.entries({ present, halfDay, paidLeave, holidayOrWeekOff, absent })) {
    if (!Number.isInteger(count)) throw new Error(`PAYROLL_INVALID_ATTENDANCE_${field.toUpperCase()}`)
  }
  if (payableDays > days) throw new Error('PAYROLL_PAYABLE_DAYS_EXCEED_MONTH')
  if (recordedDays > days) throw new Error('PAYROLL_ATTENDANCE_DAYS_EXCEED_MONTH')

  const policyValues = [
    ['overtimeMultiplier', p.overtimeMultiplier, true],
    ['standardHoursPerDay', p.standardHoursPerDay, true],
    ['pfEmployeeRate', p.pfEmployeeRate, false],
    ['pfWageCeiling', p.pfWageCeiling, true],
    ['esiEmployeeRate', p.esiEmployeeRate, false],
    ['esiEmployerRate', p.esiEmployerRate, false],
    ['esiGrossCeiling', p.esiGrossCeiling, true],
  ] as const
  for (const [field, value, mustBePositive] of policyValues) {
    const numericValue = Number(value)
    if (!Number.isFinite(numericValue) || numericValue < 0 || (mustBePositive && numericValue === 0) ||
        (field.endsWith('Rate') && numericValue > 1)) {
      throw new Error(`PAYROLL_INVALID_POLICY_${field.toUpperCase()}`)
    }
  }

  const perDay = salary / days
  const basicEarned = r2(perDay * payableDays)
  const overtimeHours = nonNeg(input.overtimeHours, 'overtime')
  const hourly = perDay / p.standardHoursPerDay
  const overtimePay = r2(hourly * p.overtimeMultiplier * overtimeHours)
  const gross = r2(basicEarned + overtimePay)

  // PF on earned basic wages only (overtime is not PF wages in this policy).
  const pfEmployee = input.pfApplicable ? r2(Math.min(basicEarned, p.pfWageCeiling) * p.pfEmployeeRate) : 0
  const esiEligible = !!input.esiApplicable && gross <= p.esiGrossCeiling
  const esiEmployee = esiEligible ? r2(gross * p.esiEmployeeRate) : 0
  const esiEmployer = esiEligible ? r2(gross * p.esiEmployerRate) : 0

  const outstanding = nonNeg(input.advanceOutstanding, 'advance')
  const instalment = nonNeg(input.advanceInstalment, 'instalment')
  const afterStatutory = r2(gross - pfEmployee - esiEmployee)
  if (afterStatutory < 0) throw new Error('PAYROLL_DEDUCTIONS_EXCEED_GROSS')
  // Recovery never exceeds the balance owed or the pay available: net pay cannot go negative.
  const advanceRecovered = r2(Math.min(instalment, outstanding, Math.max(afterStatutory, 0)))
  return {
    payableDays,
    basicEarned,
    overtimeHours,
    overtimePay,
    gross,
    pfEmployee,
    esiEmployee,
    esiEmployer,
    advanceRecovered,
    advanceRemaining: r2(outstanding - advanceRecovered),
    netPay: r2(afterStatutory - advanceRecovered),
  }
}
