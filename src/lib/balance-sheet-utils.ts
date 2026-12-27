import { roundTo2 } from './gst-utils'

/**
 * Calculate the unclassified remainder of a Balance Sheet section.
 * The total comes from all posted ledger balances of the account type;
 * displayedBalances contains the named categories already shown separately.
 */
export function calculateResidualBalance(totalBalance: number, displayedBalances: number[]): number {
  if (!Number.isFinite(totalBalance) || displayedBalances.some(value => !Number.isFinite(value))) {
    throw new TypeError('Balance Sheet balances must be finite numbers')
  }

  const displayedTotal = displayedBalances.reduce((sum, value) => sum + value, 0)
  const residual = totalBalance - displayedTotal
  if (!Number.isFinite(displayedTotal) || !Number.isFinite(residual)) {
    throw new RangeError('Balance Sheet totals exceed finite numeric precision')
  }
  const rounded = roundTo2(residual)
  return rounded === 0 ? 0 : rounded
}
