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

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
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
  const a = input.attendance
  const payableDays = nonNeg(a.present, 'present') + 0.5 * nonNeg(a.halfDay, 'halfday') + nonNeg(a.paidLeave, 'leave') + nonNeg(a.holidayOrWeekOff, "holiday")
  nonNeg(a.absent, 'absent')
  if (payableDays > days) throw new Error('PAYROLL_PAYABLE_DAYS_EXCEED_MONTH')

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
