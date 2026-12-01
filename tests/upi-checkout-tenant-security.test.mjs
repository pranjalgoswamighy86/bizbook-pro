import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('UPI queue status and verification require tenant membership before side effects', () => {
  const route = readFileSync('src/app/api/upi-checkout/route.ts', 'utf8')
  const checkStart = route.indexOf("if (action === 'check-status')")
  const verifyStart = route.indexOf("if (action === 'verify-payment')")
  const adminStart = route.indexOf("if (action === 'admin-override-verify')")
  assert.ok(checkStart >= 0 && verifyStart > checkStart && adminStart > verifyStart)

  const checkStatus = route.slice(checkStart, verifyStart)
  const verifyPayment = route.slice(verifyStart, adminStart)
  for (const [name, section] of [['check-status', checkStatus], ['verify-payment', verifyPayment]]) {
    const queueLookup = section.indexOf('subscriptionQueue.findUnique')
    const membershipGuard = section.indexOf('requireTenantAccess(auth.userId, entry.tenantId)')
    assert.ok(queueLookup >= 0, name + ' must load the queue entry')
    assert.ok(membershipGuard > queueLookup, name + ' must check membership after resolving the queue tenant')
    assert.ok(section.indexOf('if (tenantAccess instanceof NextResponse)') > membershipGuard, name + ' must fail closed when membership is missing')
    const firstSideEffect = section.search(/fetch\(|setTimeout\(|return NextResponse\.json\(\{\s*status: entry\.status/)
    assert.ok(firstSideEffect < 0 || membershipGuard < firstSideEffect, name + ' must authorize before side effects or status disclosure')
  }
})

test('UPI Super Admin override uses the shared system-admin allowlist', () => {
  const route = readFileSync('src/app/api/upi-checkout/route.ts', 'utf8')
  assert.ok(route.includes("import { isSystemAdminEmail } from '@/lib/system-admin'"))
  assert.ok(route.includes('!isSystemAdminEmail(user.email)'))
  assert.ok(!route.includes('ADMIN_OVERRIDE_EMAILS'))
})
