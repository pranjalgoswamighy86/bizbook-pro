import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('payment screenshot and UTR upload endpoint is retired', () => {
  const source = readFileSync('src/app/api/payment-proof/route.ts', 'utf8')
  assert.match(source, /Screenshot\/UTR payment proof is retired/)
  assert.match(source, /export async function POST\(\)/)
  assert.match(source, /status: 410/)
  assert.match(source, /no longer accepted/)
  assert.doesNotMatch(source, /request\.formData\(\)|arrayBuffer\(\)|writeFile|paymentProof\.create/)
})

test('legacy payment-proof download endpoint is retired without exposing stored files', () => {
  const source = readFileSync('src/app/api/payment-proof/route.ts', 'utf8')
  assert.match(source, /export async function GET\(\)/)
  assert.match(source, /Payment proof downloads are retired/)
  assert.match(source, /status: 410/)
  assert.doesNotMatch(source, /readFile|createReadStream|paymentProof\.find/)
})

test('retired proof endpoints direct customers to Razorpay reconciliation', () => {
  const upload = readFileSync('src/app/api/payment-proof/route.ts', 'utf8')
  const review = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  assert.match(upload, /Use Razorpay checkout/)
  assert.match(review, /Razorpay captured payments are credited automatically/)
})
