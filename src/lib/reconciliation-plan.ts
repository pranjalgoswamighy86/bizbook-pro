export type ReconciliationFinding = { table: string; id: string; field: string }

/** Only source-controlled opening balances have a reversible journal repair. */
export function planReconciliation<T extends ReconciliationFinding>(findings: T[]) {
  const automatic: T[] = []
  const review: T[] = []
  for (const finding of findings) {
    if (finding.table === 'OpeningBalance' && (finding.field === 'DEBTOR' || finding.field === 'CREDITOR')) {
      automatic.push(finding)
    } else {
      review.push(finding)
    }
  }
  return { automatic, review }
}
