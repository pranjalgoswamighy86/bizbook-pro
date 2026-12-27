/** Detect truncation using the extra row fetched beyond the export limit. */
export function splitBackupRows<T>(rows: T[], limit: number): { rows: T[]; truncated: boolean } {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid backup row limit')
  return { rows: rows.slice(0, limit), truncated: rows.length > limit }
}
