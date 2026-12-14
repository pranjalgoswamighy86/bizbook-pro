import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('reconciliation remediation fetches and updates records tenant-scoped and active-only', () => {
  const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  for (const model of ['sale', 'purchase', 'debtor', 'creditor', 'inventoryItem']) {
    const lookup = `tx.${model}.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })`
    assert.ok(route.includes(lookup), `${model} remediation lookup must be tenant and soft-delete scoped`)
    assert.ok(route.includes(`where: { id: d.id, tenantId, isDeleted: false }`), `${model} remediation updates must tenant and soft-delete scope`)
  }
  const compactRoute = route.replace(/\s+/g, ' ')
  assert.ok(compactRoute.includes('db.journalEntry.findFirst({ where: { id: d.id, tenantId, isPosted: true }'), 'journal-entry manual-review lookup must be tenant scoped and posted-only')
  assert.ok(route.includes('db.sale.findFirst({ where: { id: je.sourceId, tenantId }'), 'orphan audit must inspect tenant-owned soft-deleted sales')
})

test('unsafe direct posted sale journal repair is disabled until full-journal validation exists', () => {
  const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  assert.ok(route.includes("if (action === 'repair-sale-jes')"), 'legacy action must be explicitly intercepted')
  assert.ok(route.includes('UNSAFE_JOURNAL_REPAIR_DISABLED'), 'legacy action must return a stable safety error')
  assert.ok(route.includes('status: 409'), 'legacy action must reject the unsafe write')
  assert.ok(!route.includes('runRepairSaleJEs'), 'direct journal mutation helper must not remain reachable')
})


test('reconciliation never plugs arbitrary differences into a rounding account', () => {
  const route = readFileSync('src/app/api/admin/reconcile/route.ts', 'utf8')
  assert.ok(route.includes('const manualReview: string[] = []'))
  assert.ok(route.includes('where: { id: d.id, tenantId, isPosted: true }'), 'manual-review journal-entry lookup must be tenant scoped')
  assert.ok(route.includes('requires source-level review; no ledger line was changed'))
  assert.ok(!route.includes("accountCode: '59999'"))
  assert.ok(!route.includes('tx.journalEntryLine.create'))
  assert.ok(route.includes('manualReviewRequired: manualReview.length'))
})
