import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const prompt = readFileSync('src/lib/bizbook-system-knowledge.ts', 'utf8')

test('AI Support Chat knowledge describes the active Razorpay-only payment flow', () => {
  assert.match(prompt, /Razorpay checkout/)
  assert.match(prompt, /payment status and entitlements are verified by the server through Razorpay/)
  assert.doesNotMatch(prompt, /payment proof review/i)
  assert.doesNotMatch(prompt, /manual payment screenshot/i)
  assert.doesNotMatch(prompt, /TDS Register/i)
})
