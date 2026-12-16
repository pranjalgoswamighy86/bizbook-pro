import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('P&L derives revenue, direct costs and operating expenses from posted tenant ledger entries', () => {
  const source = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'pnl')")
  const end = source.indexOf("if (action === 'day-report')", start)
  assert.ok(start >= 0 && end > start, 'P&L action should exist')
  const pnl = source.slice(start, end)

  assert.match(pnl, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(pnl, /tenantId: access\.tenantId,[\s\S]*?isPosted: true/)
  assert.match(pnl, /journalEntryLine\.groupBy\([\s\S]*?by: \['accountId'\]/)
  assert.match(pnl, /entryDate = \{[\s\S]*?gte: parsedStart/)
  assert.match(pnl, /entryDate = \{[\s\S]*?lt: parsedEnd/)
  assert.match(pnl, /netByType\.get\('Revenue'\)/)
  assert.match(pnl, /netByCode\.get\('50100'\)/)
  assert.match(pnl, /netByCode\.get\('50200'\)/)
  assert.match(pnl, /netByCode\.get\('50400'\)/)
  assert.doesNotMatch(pnl, /purchasesAgg\._sum\.subtotal/)
  assert.doesNotMatch(pnl, /salaryAgg\._sum\.amount/)
})

test('P&L preserves reversal signs and keeps report metadata scoped to the authenticated tenant', () => {
  const source = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'pnl')")
  const end = source.indexOf("if (action === 'day-report')", start)
  const pnl = source.slice(start, end)

  assert.match(pnl, /netByType\.get\('Revenue'\)/)
  assert.match(pnl, /const totalRevenue = roundTo2\(revenueCredit - discountAllowed\)/)
  assert.match(pnl, /const totalCostOfGoods = roundTo2\(/)
  assert.match(pnl, /const totalSalaries = roundTo2\(netByCode\.get\('50400'\) \|\| 0\)/)
  assert.match(pnl, /salaryCount: salaryAgg\._count/)
  assert.match(pnl, /salesCount: salesAgg\._count/)
  assert.match(pnl, /purchaseCount: purchasesAgg\._count/)
  assert.match(pnl, /expenseByCategory/)
})
