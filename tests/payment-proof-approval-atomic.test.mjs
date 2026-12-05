import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('payment proof approval is conditional, idempotent, and financially atomic', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  const approvalStart = route.indexOf("// ---------- APPROVE PROOF")
  const rejectionStart = route.indexOf("// ---------- REJECT PROOF")
  assert.ok(approvalStart >= 0 && rejectionStart > approvalStart, 'approval section must exist')
  const approval = route.slice(approvalStart, rejectionStart)

  assert.ok(approval.includes("entry.status !== 'PROOF_SUBMITTED'"), 'only submitted proofs may be approved')
  assert.ok(approval.includes("tx.subscriptionQueue.updateMany({"), 'approval must atomically claim the queue entry')
  assert.ok(approval.includes("status: 'PROOF_SUBMITTED'"), 'claim must require the still-pending submitted state')
  assert.ok(approval.includes("if (claimed.count !== 1)"), 'concurrent/repeated approval must fail closed')
  assert.ok(approval.includes("await tx.subscription.upsert({"), 'subscription activation must use the same transaction')
  assert.ok(approval.includes("await tx.recharge.create({"), 'recharge ledger entry must use the same transaction')
  assert.ok(!approval.includes("db.recharge.create("), 'recharge must not be written outside the transaction')
  assert.ok(!approval.includes("db.subscription.upsert("), 'subscription must not be written outside the transaction')
})


test('payment proof review uses shared Super Admin authorization', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  assert.ok(route.includes("import { isSystemAdminEmail } from '@/lib/system-admin'"))
  assert.ok(route.includes('!isSystemAdminEmail(user.email)'))
  assert.ok(!route.includes('ADMIN_OVERRIDE_EMAILS'))
})

test('payment proof review excludes deleted tenants and conditionally rejects only submitted proofs', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  const listStart = route.indexOf("if (action === 'list-pending')")
  const approveStart = route.indexOf("if (action === 'approve')")
  const rejectStart = route.indexOf("if (action === 'reject')")
  assert.ok(listStart >= 0 && approveStart > listStart && rejectStart > approveStart)

  const list = route.slice(listStart, approveStart)
  assert.ok(list.includes("status: 'PROOF_SUBMITTED', tenant: { isDeleted: false }"))

  const approval = route.slice(approveStart, rejectStart)
  assert.ok(approval.includes("tenant: { isDeleted: false }"), 'approval claim must exclude deleted tenants')

  const rejection = route.slice(rejectStart)
  assert.ok(rejection.includes("entry.status !== 'PROOF_SUBMITTED'"), 'only submitted proofs may be rejected')
  assert.ok(rejection.includes('db.subscriptionQueue.updateMany({'), 'rejection must use a conditional update')
  assert.ok(rejection.includes("status: 'PROOF_SUBMITTED'"), 'rejection claim must require submitted state')
  assert.ok(rejection.includes("tenant: { isDeleted: false }"), 'rejection must exclude deleted tenants')
  assert.ok(rejection.includes('if (rejected.count !== 1)'), 'stale/concurrent rejection must fail closed')
})

test('Extra-ID submission never auto-approves or grants an entitlement before review', () => {
  const route = readFileSync('src/app/api/subscription/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'add-extra-id')")
  const end = route.indexOf("if (action === 'get-extra-id-info')", start)
  assert.ok(start >= 0 && end > start, 'Extra-ID purchase action must exist')
  const purchase = route.slice(start, end)

  assert.ok(purchase.includes("status: 'PROOF_SUBMITTED'"), 'Extra-ID proof must await manual review')
  assert.ok(purchase.includes('pendingApproval: true'), 'API must tell the customer approval is pending')
  assert.ok(!purchase.includes('rawDb.bankTransaction'), 'customer UTR must not be matched against tenant bank statements')
  assert.ok(!purchase.includes("status: 'AUTO_APPROVED'"), 'Extra-ID submissions must never auto-approve')
  assert.ok(!purchase.includes('maxUsersAllowed:'), 'submission must not grant a user slot')
  assert.ok(!purchase.includes('maxUsersAllowed ='), 'submission must not calculate or persist a new user limit')
})

test('Extra-ID approval grants one slot inside the conditional queue-claim transaction', () => {
  const route = readFileSync('src/app/api/payment-proof/review/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'approve')")
  const end = route.indexOf("if (action === 'reject')", start)
  assert.ok(start >= 0 && end > start, 'approval action must exist')
  const approval = route.slice(start, end)

  assert.ok(approval.includes("entry.planName === 'Extra ID (Non-View-Only)' && entry.planHours === 0"), 'Extra-ID must have a dedicated approval branch')
  assert.ok(approval.includes("tx.subscriptionQueue.updateMany({"), 'approval must claim the queue entry transactionally')
  assert.ok(approval.includes("if (claimed.count !== 1)"), 'repeated/concurrent approvals must fail closed')
  assert.ok(approval.includes("maxUsersAllowed: { increment: 1 }"), 'subsequent slot grants must use an atomic increment')
  assert.ok(approval.includes("data: { maxUsersAllowed: 4 }"), 'first paid slot must preserve the three included slots')
  assert.ok(approval.includes("return { kind: 'extra-id' as const"), 'Extra-ID approval must not fall through to hour recharge')
  assert.ok(approval.includes("message: 'Extra non-view-only user slot activated after Super Admin approval.'"))
})


test('payment proof uploads use persistent volume storage on Railway and preserve legacy reads', () => {
  const route = readFileSync('src/app/api/payment-proof/route.ts', 'utf8')
  assert.ok(route.includes("process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.BIZBOOK_DATA_DIR"), 'storage root may be configured by Railway volume path or data dir')
  assert.ok(route.includes("(process.env.RAILWAY_ENVIRONMENT ? '/app/data' : null)"), 'Railway defaults to the mounted /app/data volume')
  assert.ok(route.includes("join(VOLUME_ROOT, 'payment-proofs')"), 'proof uploads must be stored under persistent volume root')
  assert.ok(route.includes('PAYMENT_PROOF_DIR'), 'storage directory must allow explicit configuration')
  assert.ok(route.includes('Gracefully serve proofs saved by older deployments before volume-backed storage'), 'download path should attempt legacy files when persistent file is missing')
  assert.ok(route.includes('fileBuffer = await readFile(legacyPath)'), 'legacy fallback must read the previous upload directory')
})

test('payment proof download converts Node Buffer to a Web-compatible Uint8Array response body', () => {
  const route = readFileSync('src/app/api/payment-proof/route.ts', 'utf8')
  assert.ok(route.includes('new NextResponse(new Uint8Array(fileBuffer), {'), 'NextResponse body must use a Web-compatible Uint8Array')
})
