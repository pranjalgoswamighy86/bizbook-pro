import test from 'node:test'
import assert from 'node:assert/strict'
import { assertJEBalance } from '../.test-build/je-balance.js'

test('journal entries require exact equality at integer-paise precision', () => {
  assert.doesNotThrow(() => assertJEBalance([
    { accountId: 'cash', debit: 100.01, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 100.01 },
  ]))
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: 100.01, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 100.00 },
  ]), /debits=100\.01, credits=100\.00, diff=0\.01/)
})

test('journal entries reject negative, non-finite, dual-sided, and zero-value lines', () => {
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: -1, credit: 0 },
    { accountId: 'sales', debit: 0, credit: -1 },
  ]), /finite non-negative/)
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: Number.NaN, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 0 },
  ]), /finite non-negative/)
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: 1, credit: 1 },
    { accountId: 'sales', debit: 0, credit: 0 },
  ]), /positive debit OR credit/)
})

test('journal entries reject missing accounts and unsafe totals', () => {
  assert.throws(() => assertJEBalance([
    { accountId: '', debit: 1, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 1 },
  ]), /has no account/)
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: Number.MAX_VALUE, credit: 0 },
    { accountId: 'sales', debit: 0, credit: Number.MAX_VALUE },
  ]), /safe paise precision/)
})

test('journal entries reject sub-paise values that would hide an imbalance', () => {
  assert.throws(() => assertJEBalance([
    { accountId: 'cash', debit: 1.004, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 1.001 },
  ]), /whole paise/)
  assert.doesNotThrow(() => assertJEBalance([
    { accountId: 'cash', debit: 0.1 + 0.2, credit: 0 },
    { accountId: 'sales', debit: 0, credit: 0.3 },
  ]))
})
