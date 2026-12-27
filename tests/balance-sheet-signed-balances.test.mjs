import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { calculateResidualBalance } from '../.test-build/balance-sheet-utils.js'

test('residual balances round signed half-paise consistently and reject overflow', () => {
  assert.equal(calculateResidualBalance(-1.005, []), -1.01)
  assert.equal(calculateResidualBalance(1.005, []), 1.01)
  assert.equal(calculateResidualBalance(0.3, [0.1, 0.2]), 0)
  assert.throws(() => calculateResidualBalance(0, [Number.MAX_VALUE, Number.MAX_VALUE]), RangeError)
  assert.throws(() => calculateResidualBalance(Number.NaN, []), TypeError)
})

test('Balance Sheet preserves signed balances and includes inactive historical accounts', () => {
  const source = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'balance-sheet')")
  const end = source.indexOf("if (action === 'dashboard')", start)
  assert.ok(start >= 0 && end > start, 'Balance Sheet action should exist')
  const report = source.slice(start, end)

  assert.match(report, /where: \{ tenantId: access\.tenantId \}/)
  assert.doesNotMatch(report, /Math\.max\(0,\s*balanceByCode/)
  assert.doesNotMatch(report, /Math\.max\(0,\s*-balanceByCode/)
  assert.match(report, /const cashBalance = roundTo2\(balanceByCode\('10100'\)\)/)
  assert.match(report, /const accountsPayable = roundTo2\(-balanceByCode\('20100'\)\)/)
  assert.match(report, /const capital = roundTo2\(-balanceByCode\('30100'\)\)/)
  assert.match(report, /const drawings = roundTo2\(balanceByCode\('30300'\)\)/)
})

test('Balance Sheet does not subtract unrelated asset and liability groups twice', () => {
  const source = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'balance-sheet')")
  const end = source.indexOf("if (action === 'dashboard')", start)
  const report = source.slice(start, end)

  assert.match(report, /const totalAssets = roundTo2\(sumByType\('Asset'\)\)/)
  assert.match(report, /calculateResidualBalance\(totalAssets,\s*\[/)
  assert.match(report, /const totalLiabilities = roundTo2\(-sumByType\('Liability'\)\)/)
  assert.match(report, /calculateResidualBalance\(totalLiabilities,\s*\[/)
  assert.match(report, /reduce\(\(s, a\) => s - \(balanceByAccount\[a\.id\] \|\| 0\), 0\)/)
  assert.match(report, /reduce\(\(s, a\) => s \+ \(balanceByAccount\[a\.id\] \|\| 0\), 0\)/)
})

test('Balance Sheet UI renders signed negative and contra balances', () => {
  const source = readFileSync('src/components/modules/balance-sheet.tsx', 'utf8')
  assert.match(source, /data\.assets\.other !== 0/)
  assert.match(source, /data\.liabilities\.other !== 0/)
  assert.match(source, /data\.equity\.drawings !== 0/)
  assert.match(source, /formatCurrency\(-data\.equity\.drawings/)
})
