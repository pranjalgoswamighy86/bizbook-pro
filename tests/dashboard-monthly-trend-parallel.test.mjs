import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/reports/route.ts', 'utf8')
const dashboardStart = source.indexOf("if (action === 'dashboard')")
const dashboardEnd = source.indexOf("return NextResponse.json({ error: 'Invalid action' }", dashboardStart)
const dashboardBlock = source.slice(dashboardStart, dashboardEnd)

test('dashboard monthly trend schedules all six month aggregates concurrently', () => {
  assert.ok(dashboardBlock.includes('Array.from({ length: 6 }'))
  assert.ok(dashboardBlock.includes('const monthlyTrend = await Promise.all(months.map(async ({ start: monthStart, end: monthEnd, label })'))
  assert.ok(dashboardBlock.includes('const [monthSalesAgg, monthPurchasesAgg, monthExpensesAgg] = await Promise.all(['))
  assert.ok(!/for\s*\(let i = 5; i >= 0; i--\)/.test(dashboardBlock), 'monthly batches must not be awaited sequentially')
})

test('dashboard monthly trend remains tenant-scoped and keeps the same three totals', () => {
  assert.ok(dashboardBlock.includes('tenantId: access.tenantId, isDeleted: false, date: { gte: monthStart, lt: monthEnd }'))
  for (const model of ['db.sale.aggregate', 'db.purchase.aggregate', 'db.expense.aggregate']) {
    assert.ok(dashboardBlock.includes(model), 'missing ' + model)
  }
  for (const field of ['sales: monthSalesAgg._sum.totalAmount || 0', 'purchases: monthPurchasesAgg._sum.totalAmount || 0', 'expenses: monthExpensesAgg._sum.amount || 0']) {
    assert.ok(dashboardBlock.includes(field), 'monthly trend calculation changed: ' + field)
  }
})
