import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const schema = readFileSync('prisma/schema.prisma', 'utf8')
const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
const transactionStart = route.indexOf('applied = await db.$transaction(async (tx) =>')
const transactionEnd = route.indexOf('\n      } catch (error: any)', transactionStart)
const transaction = transactionStart >= 0 && transactionEnd > transactionStart
  ? route.slice(transactionStart, transactionEnd)
  : ''

test('Razorpay receipt ledger has globally unique payment and order identifiers', () => {
  const modelStart = schema.indexOf('model RazorpayPaymentReceipt {')
  const modelEnd = schema.indexOf('\n}', modelStart)
  assert.ok(modelStart >= 0 && modelEnd > modelStart, 'receipt model should exist')
  const model = schema.slice(modelStart, modelEnd)
  assert.match(model, /paymentId\s+String\s+@unique/)
  assert.match(model, /orderId\s+String\s+@unique/)
  assert.match(model, /tenantId\s+String/)
  assert.match(model, /amountPaise\s+Int/)
})

test('receipt reservation, entitlement, recharge, and audit log share one transaction', () => {
  assert.ok(transaction, 'interactive Prisma transaction should wrap payment credit')
  const reserve = transaction.indexOf('tx.razorpayPaymentReceipt.create')
  const extraIdCredit = transaction.indexOf('tx.subscription.updateMany')
  const subscriptionCredit = transaction.indexOf('tx.subscription.update({')
  const recharge = transaction.indexOf('tx.recharge.create')
  const audit = transaction.indexOf('tx.auditLog.create')
  assert.ok(reserve >= 0, 'unique receipt must be reserved')
  assert.ok(recharge > reserve, 'recharge history must follow receipt reservation')
  assert.ok(audit > recharge, 'audit record must be in the same transaction')
  assert.ok(extraIdCredit > reserve, 'Extra-ID entitlement must follow receipt reservation')
  assert.ok(subscriptionCredit > reserve, 'subscription entitlement must follow receipt reservation')
  assert.doesNotMatch(route, /await db\.recharge\.create/)
})

test('concurrent duplicate payment or order reservations return idempotently after unique conflict', () => {
  assert.match(route, /paymentId: razorpayPaymentId,\s*orderId: razorpayOrderId/)
  assert.match(route, /if \(error\?\.code === 'P2002'\)/)
  assert.match(route, /winningReceipt\.tenantId !== tenantId/)
  assert.match(route, /winningReceipt\.paymentId !== razorpayPaymentId/)
  assert.match(route, /winningReceipt\.orderId !== razorpayOrderId/)
  assert.match(route, /idempotent: true/)
})

test('Extra-ID credits use atomic initialization and increment instead of read-then-write', () => {
  assert.match(transaction, /where: \{ id: subscription\.id, maxUsersAllowed: null \},\s*data: \{ maxUsersAllowed: 4 \}/)
  assert.match(transaction, /maxUsersAllowed: \{ increment: 1 \}/)
  assert.doesNotMatch(transaction, /currentMax\s*\+\s*1/)
})

test('subscription hour and role allocations remain atomic increments', () => {
  assert.match(transaction, /remainingSeconds: \{ increment: plan\.totalSeconds \}/)
  assert.match(transaction, /totalSeconds: \{ increment: plan\.totalSeconds \}/)
  assert.match(transaction, /mainAdminHours: \{ increment: plan\.roleAllocation\.MAIN_ADMIN \}/)
  assert.match(transaction, /juniorAdminHours: \{ increment: plan\.roleAllocation\.JUNIOR_ADMIN \}/)
  assert.match(transaction, /dataEntryHours: \{ increment: plan\.roleAllocation\.DATA_ENTRY \}/)
})

test('subscription order metadata declares the purchase purpose required by verification', () => {
  const createOrderStart = route.indexOf('const order = await rzp.orders.create({', route.indexOf('// Default: RECHARGE plan purchase'))
  const verifyPurpose = route.indexOf('const verifiedPurpose = order.notes?.purpose')
  assert.ok(createOrderStart >= 0 && verifyPurpose > createOrderStart, 'subscription order creation and verification metadata should exist')
  const subscriptionOrder = route.slice(createOrderStart, verifyPurpose)
  assert.match(subscriptionOrder, /notes:\s*\{[\s\S]*?purpose:\s*'subscription'/)
})

test('legacy subscription orders without purpose metadata remain recoverable only with plan metadata', () => {
  assert.match(route, /order\.notes\?\.purpose\s*\?\?\s*\(order\.notes\?\.planHours\s*&&\s*order\.notes\?\.planName\s*\?\s*'subscription'/)
  assert.match(route, /const planHours = verifiedPlanHours/)
  assert.match(route, /const plan = planHours !== null \? PLANS\[planHours\] : null/)
  assert.match(route, /const expectedBasePrice = isLegacyOrder/)
  assert.match(route, /basePrice !== expectedBasePrice/)
  assert.match(route, /LEGACY_PLAN_BASE_PRICES\[planHours\]/)
})


test('Razorpay credits the canonical subscription from the authenticated shared owner wallet', () => {
  const route = readFileSync('src/app/api/razorpay/route.ts', 'utf8')
  assert.match(route, /where: \{ tenantId: access\.tenantId, role: 'MAIN_ADMIN', isOwner: true/)
  assert.match(route, /where: \{ userId: selectedTenantOwner\.userId, role: 'MAIN_ADMIN', isOwner: true/)
  assert.match(route, /const walletTenantIds = \[\.\.\.new Set\(ownerWalletMemberships\.map\(row => row\.tenantId\)\)\]/)
  assert.match(route, /where: \{ tenantId: \{ in: walletTenantIds\.length > 0 \? walletTenantIds : \[access\.tenantId\] \} \}/)
  assert.match(route, /orderBy: \[\{ createdAt: 'asc' \}, \{ id: 'asc' \}\]/)
  assert.doesNotMatch(route, /const subscription = await db\.subscription\.findUnique\(\{ where: \{ tenantId \} \}\)/)
})
