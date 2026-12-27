import test from 'node:test'
import assert from 'node:assert/strict'
import { validateTdsInput } from '../.test-build/tds-accounting.js'

const base = {
  date: new Date('2026-06-01T00:00:00Z'), partyName: 'Supplier',
  section: 'TEST', amount: 1000, tdsRate: 0.125, tdsAmount: 1.25,
}

test('validated deduction retains the rate used to calculate the amount', () => {
  const result = validateTdsInput(base)
  assert.equal(result.tdsRate, 0.125)
  assert.equal(result.tdsAmount, 1.25)
  assert.equal(validateTdsInput(result).tdsRate, 0.125)
})

test('deduction validation uses the stored currency amount', () => {
  assert.throws(() => validateTdsInput({ ...base, amount: 0.001, tdsAmount: 0 }), /TDS_INVALID_AMOUNT/)
  assert.throws(() => validateTdsInput({ ...base, tdsAmount: 2 }), /TDS_RATE_AMOUNT_MISMATCH/)
})
