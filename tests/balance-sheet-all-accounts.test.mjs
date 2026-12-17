import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function calculateResidualBalance(totalBalance, displayedBalances) {
  if (!Number.isFinite(totalBalance) || displayedBalances.some(value => !Number.isFinite(value))) {
    throw new TypeError('Balance Sheet balances must be finite numbers')
  }
  return Math.round((totalBalance - displayedBalances.reduce((sum, value) => sum + value, 0)) * 100) / 100
}

test('residual assets include tenant-created accounts outside standard code ranges', () => {
  const cash = 1000
  const bank = 2500
  const receivables = 400
  const inventory = 800
  const gstCredit = 180
  const customFixedAsset = 1250
  const totalAssets = cash + bank + receivables + inventory + gstCredit + customFixedAsset
  const otherAssets = calculateResidualBalance(totalAssets, [cash, bank, receivables, inventory, gstCredit])
  assert.equal(otherAssets, customFixedAsset)
  assert.equal(cash + bank + receivables + inventory + gstCredit + otherAssets, totalAssets)
})

test('residual liabilities include tenant-created accounts outside standard code ranges', () => {
  const payables = 600
  const gst = 90
  const tds = 30
  const loans = 500
  const accrued = 80
  const customLiability = 225
  const totalLiabilities = payables + gst + tds + loans + accrued + customLiability
  const otherLiabilities = calculateResidualBalance(totalLiabilities, [payables, gst, tds, loans, accrued])
  assert.equal(otherLiabilities, customLiability)
  assert.equal(payables + gst + tds + loans + accrued + otherLiabilities, totalLiabilities)
})

test('residual balances preserve negative contra-account values and paise rounding', () => {
  assert.equal(calculateResidualBalance(100.005, [25.001, -5.006]), 80.01)
  assert.throws(() => calculateResidualBalance(Number.NaN, []), /finite numbers/)
  assert.throws(() => calculateResidualBalance(10, [Number.POSITIVE_INFINITY]), /finite numbers/)
})

test('Balance Sheet totals include every tenant-owned Asset and Liability account', () => {
  const api = readFileSync('src/app/api/reports/route.ts', 'utf8')
  const start = api.indexOf("if (action === 'balance-sheet')")
  const end = api.indexOf("if (action === 'dashboard')", start)
  assert.ok(start >= 0 && end > start, 'Balance Sheet action should exist')
  const report = api.slice(start, end)
  assert.match(report, /calculateResidualBalance\(totalAssets,\s*\[/)
  assert.match(report, /calculateResidualBalance\(totalLiabilities,\s*\[/)
  assert.match(report, /const totalAssets = roundTo2\(sumByType\('Asset'\)\)/)
  assert.match(report, /const totalLiabilities = roundTo2\(-sumByType\('Liability'\)\)/)
  assert.doesNotMatch(report, /sumByType\('Asset', \['10500'/)
  assert.doesNotMatch(report, /sumByType\('Liability', \['20600'/)
})
