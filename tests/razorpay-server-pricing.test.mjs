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
  assert.match(route, /basePrice !== expectedBasePrice/)
  assert.match(route, /\[0, expectedSurcharge\]\.includes\(surcharge\)/)
})

test('price validation completes before any paid entitlement update', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  const validationEnd = route.indexOf('// Resolve the same canonical subscription row used by the shared wallet')
  const extraIdCredit = route.indexOf('tx.subscription.updateMany')
  const planCredit = route.indexOf('remainingSeconds: { increment: plan.totalSeconds }')
  assert.ok(validationEnd > 0, 'pricing validation section should exist')
  assert.ok(extraIdCredit > validationEnd, 'Extra-ID credit must happen after validation')
  assert.ok(planCredit > validationEnd, 'subscription credit must happen after validation')
})


test('subscription plan discount is reduced by 20% for every plan', () => {
  const plans = readFileSync('src/lib/subscription-plans.ts', 'utf8')
  const expected = [
    { hours: 50, mrp: 749, discount: 64, finalPrice: 269.64 },
    { hours: 100, mrp: 1449, discount: 68, finalPrice: 463.68 },
    { hours: 200, mrp: 2849, discount: 72, finalPrice: 797.72 },
    { hours: 500, mrp: 7049, discount: 74.4, finalPrice: 1804.54 },
    { hours: 1000, mrp: 14049, discount: 76.8, finalPrice: 3259.37 },
  ]
  for (const plan of expected) {
    const block = plans.slice(plans.indexOf(`hours: ${plan.hours},`))
    assert.ok(block.includes(`mrp: ${plan.mrp},`))
    assert.ok(block.includes(`discountPercent: ${plan.discount},`))
    assert.ok(block.includes(`finalPrice: ${plan.finalPrice},`))
    const calculated = Math.round((plan.mrp * (1 - plan.discount / 100) + Number.EPSILON) * 100) / 100
    assert.equal(plan.finalPrice, calculated, `plan ${plan.hours}h must match the reduced discount`)
  }
})

test('subscription display and Razorpay use one shared server-side pricing source', () => {
  const subscription = readFileSync('src/app/api/subscription/route.ts', 'utf8')
  const razorpay = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  const ui = readFileSync('src/components/modules/subscription.tsx', 'utf8')
  assert.match(subscription, /SUBSCRIPTION_PLANS as PLANS/)
  assert.match(razorpay, /SUBSCRIPTION_PLANS_BY_HOURS as PLANS/)
  assert.match(razorpay, /const basePrice = plan\.finalPrice/)
  assert.match(razorpay, /calculateSubscriptionSurcharge\(basePrice, hasExtraUsers\)/)
  assert.match(ui, /const finalPrice = plan\.finalPrice/)
})

test('subscription checkout stores the true discount percentage and final base price', () => {
  const razorpay = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(razorpay, /discountPercent: plan\.discountPercent/)
  assert.ok(razorpay.includes('discountPercent: verifiedPlanDiscountPercent ?? plan.discountPercent'))
  assert.ok(razorpay.includes('discountAmount: plan.finalPrice'))
  assert.ok(razorpay.includes('discountAmount: verifiedPlanBasePrice ?? plan.finalPrice'))
  assert.doesNotMatch(razorpay, /Math\.round\(\(plan\.discountAmount \/ plan\.mrp\) \* 100\)/)
})

test('old pending checkout orders remain verifiable and retain their original recorded price', () => {
  const razorpay = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(razorpay, /const LEGACY_PLAN_BASE_PRICES/)
  assert.match(razorpay, /const LEGACY_PLAN_DISCOUNT_PERCENT/)
  assert.match(razorpay, /const isLegacyOrder = !pricingVersion/)
  assert.match(razorpay, /const expectedBasePrice = isLegacyOrder/)
  assert.match(razorpay, /const expectedDiscountPercent = isLegacyOrder/)
  assert.match(razorpay, /verifiedPlanBasePrice = expectedBasePrice/)
  assert.match(razorpay, /verifiedPlanDiscountPercent = expectedDiscountPercent/)
  assert.equal(razorpay.split('discountPercent: verifiedPlanDiscountPercent ?? plan.discountPercent').length - 1, 2)
  assert.equal(razorpay.split('discountAmount: verifiedPlanBasePrice ?? plan.finalPrice').length - 1, 2)
  assert.match(razorpay, /pricingVersion: SUBSCRIPTION_PRICING_VERSION/)
})

test('subscription surcharge is rounded to paise identically for checkout and verification', () => {
  const pricing = readFileSync('src/lib/subscription-plans.ts', 'utf8')
  const razorpay = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(pricing, /Math\.round\(\(amount \+ Number\.EPSILON\) \* 100\) \/ 100/)
  assert.match(pricing, /roundSubscriptionPrice\(finalPrice \* 0\.15\)/)
  assert.ok((razorpay.match(/calculateSubscriptionSurcharge\(/g) || []).length >= 2)
})

test('extra-user surcharge uses the same pooled wallet count as the subscription page', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  const ui = readFileSync('src/components/modules/subscription.tsx', 'utf8')
  assert.match(route, /role: 'MAIN_ADMIN', isOwner: true/)
  assert.match(route, /tenantId: \{ in: walletTenantIds \}/)
  assert.match(route, /distinct: \['userId'\]/)
  assert.match(route, /const reservedSlotsCount = walletSubscriptions\.reduce/)
  assert.match(route, /Math\.max\(actualNonViewOnlyCount, reservedSlotsCount\)/)
  assert.match(ui, /Math\.max\(actualNonViewOnly, maxUsers\)/)
  assert.match(ui, /roundSubscriptionPrice\(rechargePlan\.finalPrice \* 0\.15\)/)
})

test('new default subscription records use the revised 50-hour plan pricing', () => {
  const schema = readFileSync('prisma/schema.prisma', 'utf8')
  const start = schema.indexOf('model Subscription {')
  const end = schema.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start)
  const model = schema.slice(start, end)
  assert.match(model, /mrp\s+Float\s+@default\(749\)/)
  assert.match(model, /discountPercent\s+Float\s+@default\(64\)/)
  assert.match(model, /discountAmount\s+Float\s+@default\(269\.64\)/)
})

test('subscription UI describes the extra-user surcharge as one flat 15% surcharge', () => {
  const ui = readFileSync('src/components/modules/subscription.tsx', 'utf8')
  assert.ok(ui.includes('15% of plan base price when one or more extra non-view-only users are present'))
  assert.doesNotMatch(ui, /15% of plan base price<\/strong> per extra ID/)
})
