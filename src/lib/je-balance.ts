// Journal-entry validation uses integer paise after applying the application's
// documented two-decimal rounding policy. A one-paise difference is not a
// tolerance: it is an imbalance and must prevent posting.

export interface JELineInput {
  accountId: string
  debit: number
  credit: number
  description?: string | null
}

function toPaise(value: number, field: string, lineIndex: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`[JE BALANCE ERROR] Invalid ${field} on journal line ${lineIndex + 1}: expected a finite non-negative amount.`)
  }
  // Reject sub-paise amounts because journal lines are stored as supplied.
  // Allow only the small representation error from ordinary floating-point sums.
  const [coefficient, exponent = '0'] = Math.abs(value).toString().split('e')
  const shifted = Number(`${coefficient}e${Number(exponent) + 2}`)
  if (!Number.isFinite(shifted) || shifted > Number.MAX_SAFE_INTEGER) {
    throw new Error(`[JE BALANCE ERROR] ${field} on journal line ${lineIndex + 1} exceeds safe paise precision.`)
  }
  const paise = Math.round(shifted)
  const tolerance = Math.min(1e-7, 8 * Number.EPSILON * Math.max(1, shifted))
  if (!Number.isSafeInteger(paise) || Math.abs(shifted - paise) > tolerance) {
    throw new Error(`[JE BALANCE ERROR] ${field} on journal line ${lineIndex + 1} must be expressed in whole paise.`)
  }
  return paise
}

export function assertJEBalance(lines: JELineInput[], context?: string): void {
  const label = context || 'Journal Entry'
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error(`[JE BALANCE ERROR] ${label}: at least two journal lines are required.`)
  }

  let debitPaise = 0
  let creditPaise = 0
  for (const [index, line] of lines.entries()) {
    if (!line || typeof line.accountId !== 'string' || !line.accountId.trim()) {
      throw new Error(`[JE BALANCE ERROR] ${label}: journal line ${index + 1} has no account.`)
    }
    const debit = toPaise(line.debit, 'debit', index)
    const credit = toPaise(line.credit, 'credit', index)
    if ((debit > 0 && credit > 0) || (debit === 0 && credit === 0)) {
      throw new Error(`[JE BALANCE ERROR] ${label}: each line must contain a positive debit OR credit, never both or neither (line ${index + 1}).`)
    }
    debitPaise += debit
    creditPaise += credit
    if (!Number.isSafeInteger(debitPaise) || !Number.isSafeInteger(creditPaise)) {
      throw new Error(`[JE BALANCE ERROR] ${label}: journal total exceeds safe paise precision.`)
    }
  }

  if (debitPaise !== creditPaise) {
    const totalDebits = (debitPaise / 100).toFixed(2)
    const totalCredits = (creditPaise / 100).toFixed(2)
    const diff = ((debitPaise - creditPaise) / 100).toFixed(2)
    const msg = `[JE BALANCE ERROR] ${label}: debits=${totalDebits}, credits=${totalCredits}, diff=${diff}. Lines: ${JSON.stringify(lines.map(l => ({ d: l.debit, c: l.credit }))) }`
    console.error(msg)
    throw new Error(msg)
  }
}

/**
 * Create a journal entry only after its lines pass assertJEBalance.
 * `dropZeroLines` defaults to true for entries whose reference starts with
 * REVERSAL- (copies of legacy entries): a line with no
 * debit and no credit has no accounting effect, so it is omitted rather than
 * blocking the reversal.
 */
export async function createBalancedJournalEntry(
  tx: { journalEntry: { create: (args: any) => Promise<any> } },
  args: { data: { lines: { create: JELineInput[] } } & Record<string, any>; [key: string]: any },
  options: { dropZeroLines?: boolean; context?: string } = {},
) {
  let lines = args?.data?.lines?.create
  if (!Array.isArray(lines)) {
    throw new Error('[JE BALANCE ERROR] Journal entry lines must be supplied as lines.create.')
  }
  const isReversal = typeof args.data.reference === 'string' && args.data.reference.startsWith('REVERSAL-')
  if (options.dropZeroLines ?? isReversal) {
    lines = lines.filter((l) => Number(l.debit) !== 0 || Number(l.credit) !== 0)
  }
  assertJEBalance(lines, options.context || String(args.data.reference || 'Journal Entry'))
  return tx.journalEntry.create({ ...args, data: { ...args.data, lines: { create: lines } } })
}
