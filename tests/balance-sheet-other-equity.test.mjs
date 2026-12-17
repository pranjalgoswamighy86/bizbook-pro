import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Balance Sheet includes equity outside capital, retained earnings and drawings', () => {
  const api = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = api.indexOf("if (action === 'balance-sheet')")
  const end = api.indexOf("if (action === 'dashboard')", start)
  assert.ok(start >= 0 && end > start, 'Balance Sheet action should exist')
  const report = api.slice(start, end)

  assert.match(report, /const otherEquity = roundTo2\(\s*-sumByType\('Equity'\)/)
  assert.match(report, /const totalEquity = capital \+ retainedEarnings \+ otherEquity \+ currentPeriodNetIncome - drawings/)
  assert.match(report, /otherEquity,/)

  const ui = readFileSync('src/components/modules/balance-sheet.tsx', 'utf8')
  assert.match(ui, /'Particular': 'Other Equity'/)
  assert.match(ui, /data\.equity\.otherEquity/)
})
