import test from 'node:test'
import assert from 'node:assert/strict'
import { allocateWalletUsage, sumWalletRemainingSeconds } from '../.test-build/subscription-wallet.js'

test('combines remaining seconds across all company wallet rows', () => {
  assert.equal(sumWalletRemainingSeconds([{ remainingSeconds: 3600 }, { remainingSeconds: 1800 }, { remainingSeconds: 0 }]), 5400)
})
test('ignores negative and invalid legacy balances when aggregating', () => {
  assert.equal(sumWalletRemainingSeconds([{ remainingSeconds: -50 }, { remainingSeconds: Number.NaN }, { remainingSeconds: 120 }]), 120)
})
test('allocates usage across multiple company wallets in order', () => {
  assert.deepEqual(allocateWalletUsage([{ id: 'company-a', remainingSeconds: 120 }, { id: 'company-b', remainingSeconds: 500 }], 200), [
    { id: 'company-a', secondsToDeduct: 120, remainingAfter: 0 },
    { id: 'company-b', secondsToDeduct: 80, remainingAfter: 420 },
  ])
})
test('does not allocate more seconds than the combined available balance', () => {
  assert.deepEqual(allocateWalletUsage([{ id: 'company-a', remainingSeconds: 0 }, { id: 'company-b', remainingSeconds: 90 }], 300), [{ id: 'company-b', secondsToDeduct: 90, remainingAfter: 0 }])
})
test('rejects invalid usage amounts', () => {
  assert.throws(() => allocateWalletUsage([], 0), RangeError)
  assert.throws(() => allocateWalletUsage([], 1.5), RangeError)
})

test('allocation and totals consistently ignore non-finite legacy balances', () => {
  const wallets = [{ id: 'invalid', remainingSeconds: Infinity }, { id: 'valid', remainingSeconds: 90 }]
  assert.equal(sumWalletRemainingSeconds(wallets), 90)
  assert.deepEqual(allocateWalletUsage(wallets, 30), [{ id: 'valid', secondsToDeduct: 30, remainingAfter: 60 }])
})

test('rejects duplicate wallet rows and unsafe integer totals', () => {
  assert.throws(() => allocateWalletUsage([{ id: 'a', remainingSeconds: 10 }, { id: 'a', remainingSeconds: 10 }], 15), RangeError)
  assert.throws(() => allocateWalletUsage([], Number.MAX_SAFE_INTEGER + 1), RangeError)
  assert.throws(() => sumWalletRemainingSeconds([{ remainingSeconds: Number.MAX_SAFE_INTEGER }, { remainingSeconds: 1 }]), RangeError)
})
