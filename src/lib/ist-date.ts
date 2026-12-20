// India Standard Time (UTC+05:30, no daylight saving) calendar boundaries.
// Report windows are business-calendar days in IST, never server-local or UTC days.

export const IST_OFFSET_MS = 330 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** Instant of 00:00 IST for the IST calendar date containing `instant`. */
export function startOfIstDay(instant: Date): Date {
  const shifted = instant.getTime() + IST_OFFSET_MS
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - IST_OFFSET_MS)
}

/** Parse "YYYY-MM-DD" as 00:00 IST. Returns null for anything else or an invalid calendar date. */
export function parseIstDateOnly(value: unknown): Date | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return null
  const utcMidnight = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const check = new Date(utcMidnight)
  if (check.toISOString().slice(0, 10) !== value.trim()) return null
  return new Date(utcMidnight - IST_OFFSET_MS)
}

/** Half-open [start, end) window for one IST calendar day. Accepts a date-only string or an instant. */
export function istDayWindow(value: string | Date): { start: Date; end: Date } | null {
  const start = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
    ? parseIstDateOnly(value)
    : (() => { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : startOfIstDay(d) })()
  if (!start) return null
  return { start, end: new Date(start.getTime() + DAY_MS) }
}

/** Half-open window for the IST calendar month `monthsAgo` months before the month containing `now`. */
export function istMonthWindow(now: Date, monthsAgo = 0): { start: Date; end: Date; label: Date } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS)
  const y = ist.getUTCFullYear()
  const m = ist.getUTCMonth() - monthsAgo
  const start = new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS)
  const end = new Date(Date.UTC(y, m + 1, 1) - IST_OFFSET_MS)
  return { start, end, label: new Date(Date.UTC(y, m, 1)) }
}
