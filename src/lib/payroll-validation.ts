/**
 * Parse a payroll accounting date without allowing invalid user input to
 * reach Prisma. Accept ISO date-only values and ISO date-time values.
 * Missing dates retain the existing default-to-today behavior.
 */
export function parsePayrollDate(value: unknown, now: Date = new Date()): Date | null {
  if (value === undefined || value === null || value === '') return new Date(now.getTime())
  if (typeof value !== 'string') return null

  const input = value.trim()
  if (!input) return new Date(now.getTime())
  const isoPattern = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/
  if (!isoPattern.test(input)) return null

  const datePart = input.slice(0, 10)
  const calendarDate = new Date(datePart + 'T00:00:00.000Z')
  if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== datePart) return null

  const parsed = new Date(input)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}
