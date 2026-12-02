import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Razorpay verification rejects missing and unknown purchase purposes', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(route, /const verifiedPurpose = order\.notes\?\.purpose/)
  assert.match(route, /verifiedPurpose !== 'subscription' && verifiedPurpose !== 'extra-id'/)
  assert.doesNotMatch(route, /order\.notes\?\.purpose \|\| 'subscription'/)
})

test('Extra-ID verification enforces fixed ₹149 base price and no surcharge', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(route, /basePrice !== 149 \|\| surcharge !== 0/)
  assert.match(route, /Extra-ID orders must use the fixed ₹149 price with no plan surcharge/)
})

test('Razorpay verification recalculates gateway fee and GST from validated price', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(route, /Math\.round\(\(basePrice \+ surcharge\) \* 0\.02 \* 100\) \/ 100/)
  assert.match(route, /Math\.round\(expectedGatewayFee \* 0\.18 \* 100\) \/ 100/)
  assert.match(route, /gatewayFee !== expectedGatewayFee/)
  assert.match(route, /gatewayFeeTax !== expectedGatewayFeeTax/)
})

test('subscription pricing is checked against the approved plan table', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(route, /basePrice !== plan\.discountAmount/)
  assert.match(route, /allowedSurcharges\.includes\(surcharge\)/)
})

test('price validation completes before any paid entitlement update', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  const validationEnd = route.indexOf('// Payment verified — find subscription')
  const extraIdCredit = route.indexOf('data: { maxUsersAllowed: currentMax + 1 }')
  const planCredit = route.indexOf('remainingSeconds: { increment: plan.totalSeconds }')
  assert.ok(validationEnd > 0, 'pricing validation section should exist')
  assert.ok(extraIdCredit > validationEnd, 'Extra-ID credit must happen after validation')
  assert.ok(planCredit > validationEnd, 'subscription credit must happen after validation')
})
