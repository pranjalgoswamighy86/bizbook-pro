import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRegistrationEmail } from '../.test-build/registration-policy.js'

test('trims and lowercases registration email identities', () => {
  assert.equal(normalizeRegistrationEmail('  PrAnJaL@Example.COM  '), 'pranjal@example.com')
})

test('normalization is stable for canonical email addresses', () => {
  assert.equal(normalizeRegistrationEmail('user@example.com'), 'user@example.com')
})
