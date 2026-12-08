import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FREE_TIER_VALIDITY_DAYS,
  createFreeTierGrant,
  getFreeTierHours,
  isSubscriptionUsable,
} from '../.test-build/free-tier-policy.js'

test('allocates 100 hours for registrations 1 through 500', () => {
  for (const registrationNumber of [1, 2, 499, 500]) {
    assert.equal(getFreeTierHours(registrationNumber), 100)
  }
})

test('allocates 50 hours for registrations 501 through 10,000', () => {
  for (const registrationNumber of [501, 502, 9999, 10000]) {
    assert.equal(getFreeTierHours(registrationNumber), 50)
  }
})

test('allocates 20 hours after registration 10,000', () => {
  for (const registrationNumber of [10001, 10002, 50000]) {
    assert.equal(getFreeTierHours(registrationNumber), 20)
  }
})

test('rejects invalid registration numbers', () => {
  for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => getFreeTierHours(value), RangeError)
  }
})

test('new free grants expire exactly 30 days after allocation', () => {
  const grantedAt = new Date('2026-12-08T12:00:00.000Z')
  const grant = createFreeTierGrant(500, grantedAt)
  assert.equal(FREE_TIER_VALIDITY_DAYS, 30)
  assert.equal(grant.hours, 100)
  assert.equal(grant.totalSeconds, 100 * 3600)
  assert.equal(grant.startDate.toISOString(), '2026-12-08T12:00:00.000Z')
  assert.equal(grant.endDate.toISOString(), '2027-01-07T12:00:00.000Z')
})

test('expired free balances cannot be used', () => {
  const now = new Date('2027-01-08T00:00:00.000Z')
  assert.equal(isSubscriptionUsable({ isFreeTier: true, endDate: new Date('2027-01-07T12:00:00.000Z') }, now), false)
})

test('unexpired free balances remain usable', () => {
  const now = new Date('2027-01-01T00:00:00.000Z')
  assert.equal(isSubscriptionUsable({ isFreeTier: true, endDate: new Date('2027-01-07T12:00:00.000Z') }, now), true)
})

test('paid balances are not changed by the free-tier expiry policy', () => {
  const now = new Date('2027-01-08T00:00:00.000Z')
  assert.equal(isSubscriptionUsable({ isFreeTier: false, endDate: new Date('2026-01-01T00:00:00.000Z') }, now), true)
})

test('legacy free balances without an expiry remain compatible', () => {
  assert.equal(isSubscriptionUsable({ isFreeTier: true, endDate: null }), true)
})
