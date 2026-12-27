import test from 'node:test'
import assert from 'node:assert/strict'
import { planReconciliation } from '../.test-build/reconciliation-plan.js'

test('only identified opening-balance journal repairs are automatic', () => {
  const findings = [
    { table: 'OpeningBalance', id: 'd1', field: 'DEBTOR' },
    { table: 'OpeningBalance', id: 'c1', field: 'CREDITOR' },
    { table: 'OpeningBalance', id: 'x1', field: 'unknown' },
    ...['Sale', 'Purchase', 'Debtor', 'Creditor', 'InventoryItem', 'JournalEntry']
      .map(table => ({ table, id: table, field: 'balance' })),
  ]
  const plan = planReconciliation(findings)
  assert.deepEqual(plan.automatic.map(finding => finding.id), ['d1', 'c1'])
  assert.equal(plan.review.length, 7)
  assert.equal(plan.automatic.length + plan.review.length, findings.length)
})
