import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeEmail,
  normalizeIndianPhone,
  resolvePasswordResetEmail,
} from '../.test-build/tenant-identity.js'

const authRoute = readFileSync('src/app/api/auth/route.ts', 'utf8')
const tenantRoute = readFileSync('src/app/api/tenants/route.ts', 'utf8')
const importRoute = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const searchRoute = readFileSync('src/app/api/ai-smart-search/route.ts', 'utf8')
const reportsRoute = readFileSync('src/app/api/reports/route.ts', 'utf8')
const schema = readFileSync('prisma/schema.prisma', 'utf8')
const migration = readFileSync('scripts/migrate-tenant-identities.js', 'utf8')
const protection = readFileSync('scripts/protect-tenants.js', 'utf8')
const systemAdmin = readFileSync('src/lib/system-admin.ts', 'utf8')

test('canonicalizes Indian mobile and email identities', () => {
  assert.equal(normalizeIndianPhone('+91 98765 43210'), '9876543210')
  assert.equal(normalizeIndianPhone('91 9876543210'), '9876543210')
  assert.equal(normalizeIndianPhone('09876543210'), '9876543210')
  assert.equal(normalizeEmail('  Owner@Example.COM  '), 'owner@example.com')
})

test('legacy super-admin password reset is directed to the real inbox', () => {
  assert.equal(resolvePasswordResetEmail(' ADMIN@BIZBOOK.PRO '), 'pranjalgoswamighy86@gmail.com')
  assert.match(authRoute, /resolvePasswordResetEmail\(rawIdentifier\)/)
  assert.match(authRoute, /const resetEmail = resolvePasswordResetEmail\(targetUser\.email\)/)
  assert.match(authRoute, /email: resetEmail,[\s\S]*purpose: 'reset'/)
  assert.match(authRoute, /data: \{ email: resetEmail, otp, expiresAt \}/)
  assert.match(authRoute, /email: \{ in: \[email, LEGACY_SUPER_ADMIN_EMAIL\]/)
  assert.match(migration, /LEGACY_EMAIL = 'admin@bizbook\.pro'/)
  assert.match(migration, /await tx\.user\.delete\(\{ where: \{ id: legacyUser\.id \} \}\)/)
  assert.match(migration, /where: \{ role: 'SUPER_ADMIN', email: \{ not: PRIMARY_EMAIL \} \}/)
  // The system-admin allowlist never grants the placeholder address access.
  assert.match(systemAdmin, /value !== LEGACY_SUPER_ADMIN_EMAIL/)
  assert.match(systemAdmin, /new Set\(\[\.\.\.configuredList, \.\.\.individualEmails, SUPER_ADMIN_EMAIL\]\)/)
})

test('startup removes only the invalid test tenant and preserves the primary tenant', () => {
  assert.match(migration, /INVALID_TEST_TENANT_ID = 'cmqo65a7w0008pl01awxi050c'/)
  assert.match(migration, /PRIMARY_TENANT_ID = '9101555075'/)
  assert.match(migration, /primary\?\.id === INVALID_TEST_TENANT_ID/)
  assert.match(migration, /DELETE FROM "JournalEntryLine" WHERE "entryId" IN \(SELECT "id" FROM "JournalEntry" WHERE "tenantId" = \$1\)/)
  assert.match(migration, /DELETE FROM "SalaryPayment" WHERE "tenantId" = \$1/)
  assert.match(migration, /DELETE FROM "BatchAllocation" WHERE "tenantId" = \$1/)
  assert.match(migration, /DELETE FROM "RazorpayPaymentReceipt" WHERE "tenantId" = \$1/)
  assert.match(migration, /await tx\.tenant\.delete\(\{ where: \{ id: tenantId \} \}\)/)
  assert.match(migration, /Refusing to remove the invalid test tenant while it still owns the super-admin identity/)
  assert.match(protection, /WHERE id <> 'cmqo65a7w0008pl01awxi050c'/)
})

test('tenant and user email/mobile identities have database uniqueness and API checks', () => {
  assert.match(schema, /phone\s+String\?\s+@unique/)
  assert.match(schema, /email\s+String\?\s+@unique/)
  assert.match(schema, /email\s+String\s+@unique/)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_phone_key"/)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_email_key"/)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key"/)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key"/)
  assert.match(authRoute, /DUPLICATE_MOBILE_ERROR/)
  assert.match(authRoute, /error: DUPLICATE_MOBILE_ERROR,[\s\S]{0,120}status: 409/)
  assert.match(authRoute, /WITH lock_guard AS MATERIALIZED/)
  assert.match(tenantRoute, /DUPLICATE_MOBILE_ERROR/)
  assert.match(tenantRoute, /DUPLICATE_EMAIL_ERROR/)
  assert.match(tenantRoute, /error: DUPLICATE_EMAIL_ERROR \}, \{ status: 409 \}/)
  assert.match(tenantRoute, /TENANT_IDENTITY_DUPLICATE_PHONE/)
  // A second company can never be attached to an existing identity.
  assert.match(authRoute, /ONE_BUSINESS_PER_IDENTITY_ERROR/)
  assert.match(authRoute, /code: 'ONE_BUSINESS_PER_IDENTITY'/)
})

test('business detail email changes synchronize with the tenant owner account only', () => {
  assert.match(tenantRoute, /tx\.user\.update\(\{[\s\S]*email: cleanData\.email/)
  assert.match(tenantRoute, /cleanData\.phone/)
  assert.match(tenantRoute, /owner\?\.role === 'SUPER_ADMIN'/)
  assert.match(tenantRoute, /const owner = ownerLink\?\.user \?\? null/)
  assert.doesNotMatch(tenantRoute, /ownerLink\?\.user \?\? await db\.user\.findUnique/)
  assert.match(tenantRoute, /cleanData\.email === LEGACY_SUPER_ADMIN_EMAIL/)
  assert.match(migration, /business-identity-uniqueness-2026-12/)
  assert.match(migration, /skipDuplicates: true/)
  assert.match(migration, /identity-contact-detached-/)
})

test('local AI search failure does not return a success-shaped fallback summary', () => {
  assert.match(importRoute, /code: 'LOCAL_SEARCH_UNAVAILABLE'/)
  assert.match(importRoute, /status: 503/)
  assert.doesNotMatch(importRoute, /provider: 'fallback'/)
  assert.match(searchRoute, /code: 'LOCAL_SEARCH_UNAVAILABLE'/)
  assert.match(searchRoute, /status: 503/)
  assert.doesNotMatch(searchRoute, /provider: 'fallback'/)
})

test('dashboard profit uses posted tenant ledger entries and validates date ranges', () => {
  const dashboard = reportsRoute.slice(reportsRoute.indexOf("if (action === 'dashboard')"))
  assert.match(dashboard, /incomeStatementLines/)
  assert.match(dashboard, /incomeStatementRevenue - incomeStatementExpenses/)
  assert.match(dashboard, /tenantId: access\.tenantId, isPosted: true/)
  assert.match(dashboard, /A valid reporting date range is required\./)
  assert.match(dashboard, /if \(parsedStart \|\| parsedEnd\)/)
  assert.match(dashboard, /paidDate: parsedStart \|\| parsedEnd/)
  assert.doesNotMatch(dashboard, /salesForPnL\.reduce/)
  assert.doesNotMatch(dashboard, /purchaseAgg\._sum\.subtotal/)
})
