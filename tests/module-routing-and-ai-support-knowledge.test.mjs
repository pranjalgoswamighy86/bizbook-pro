import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync('src/app/page.tsx', 'utf8')
const sidebar = readFileSync('src/components/app/sidebar.tsx', 'utf8')
const prompt = readFileSync('src/lib/bizbook-system-knowledge.ts', 'utf8')

test('TDS / TCS register is reachable from the production app sidebar and router', () => {
  assert.match(sidebar, /id: 'tds-register', label: 'TDS \/ TCS Register'/)
  assert.match(page, /lazy\(\(\) => import\('@\/components\/modules\/tds-register'\)/)
  assert.match(page, /case 'tds-register': return <TDSRegister \/>/)
})

test('AI Support Chat knowledge describes the active Razorpay-only payment flow', () => {
  assert.match(prompt, /Razorpay checkout/)
  assert.match(prompt, /payment status and entitlements are verified by the server through Razorpay/)
  assert.doesNotMatch(prompt, /payment proof review/i)
  assert.doesNotMatch(prompt, /manual payment screenshot/i)
})
