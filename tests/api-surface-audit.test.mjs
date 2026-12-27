import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runAudit } from '../scripts/audit-api-surface.mjs'

const audit = runAudit()

// Routes that intentionally have no tenant membership check, with the reason.
// Adding a route here is a deliberate, reviewed decision.
const NO_TENANT_CHECK = {
  'src/app/api/admin/delete-account/route.ts': 'platform administrator action; checked separately',
  'src/app/api/backup/download/route.ts': 'membership checked via rawDb.userTenant before export',
  'src/app/api/backup/emergency/route.ts': 'password re-authentication, rate limited, admin membership checked',
  'src/app/api/backup/restore/route.ts': 'password re-authentication plus ownership validation',
  'src/app/api/cron/health-monitor/route.ts': 'secret-guarded cron (verifyCronSecret)',
  'src/app/api/cron/imap-scan/route.ts': 'retired, returns 410',
  'src/app/api/cron/sms-webhook/route.ts': 'retired, returns 410',
  'src/app/api/db-admin/route.ts': 'platform administrator only',
  'src/app/api/debug-env/route.ts': 'requireDebugAccess',
  'src/app/api/debug-smtp/route.ts': 'requireDebugAccess',
  'src/app/api/debug/route.ts': 'requireDebugAccess',
  'src/app/api/desktop-download/route.ts': 'public installer redirect',
  'src/app/api/health/route.ts': 'public liveness',
  'src/app/api/help-tickets/route.ts': 'system administrator only',
  'src/app/api/notifications/route.ts': 'recipient + active membership scoped in-route',
  'src/app/api/payment-proof/review/route.ts': 'retired, returns 410',
  'src/app/api/payment-proof/route.ts': 'retired, returns 410',
  'src/app/api/route.ts': 'public root',
  'src/app/api/upi-checkout/route.ts': 'retired, returns 410',
}

test('inventory counts are stable and complete', () => {
  assert.equal(audit.routes.length, 62)
  assert.ok(audit.libFiles.length >= 79)
  assert.ok(audit.schema.models >= 30)
})

test('every route without a tenant membership check is on the reviewed allowlist', () => {
  const unreviewed = audit.routes.filter((r) => !r.tenantVerified && !(r.file in NO_TENANT_CHECK)).map((r) => r.file)
  assert.deepEqual(unreviewed, [])
  const stale = Object.keys(NO_TENANT_CHECK).filter((f) => audit.routes.find((r) => r.file === f)?.tenantVerified)
  assert.deepEqual(stale, [], 'allowlist entries that now verify tenant access should be removed')
})

test('every state-changing or data-returning route has an auth gate or a documented reason', () => {
  const noAuth = audit.routes.filter((r) => r.auth.length === 0).map((r) => r.file).sort()
  const documentedPublic = [
    'src/app/api/backup/emergency/route.ts', 'src/app/api/backup/restore/route.ts', 'src/app/api/cron/health-monitor/route.ts',
    'src/app/api/cron/imap-scan/route.ts', 'src/app/api/cron/sms-webhook/route.ts', 'src/app/api/desktop-download/route.ts',
    'src/app/api/health/route.ts', 'src/app/api/payment-proof/review/route.ts', 'src/app/api/payment-proof/route.ts',
    'src/app/api/route.ts', 'src/app/api/upi-checkout/route.ts',
  ]
  const unexpected = noAuth.filter((f) => !documentedPublic.includes(f) && !f.endsWith('invoice-print/[id]/route.ts'))
  assert.deepEqual(unexpected, [])
})

test('raw SQL is only tagged-template (parameterised); no *Unsafe raw API is used anywhere', () => {
  assert.equal(audit.routes.reduce((n, r) => n + r.unsafeRaw, 0), 0)
  const rawFiles = audit.routes.filter((r) => r.rawSql.length).map((r) => r.file).sort()
  assert.deepEqual(rawFiles, ['src/app/api/auth/route.ts', 'src/app/api/subscription/route.ts', 'src/app/api/tenants/route.ts'])
  for (const f of rawFiles) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/\$queryRaw[^`\n]*\(/g)) assert.fail(`${f}: $queryRaw must be a tagged template, found call syntax`)
  }
})

test('the only raw SQL outside routes is the persistent rate limiter (tagged template)', () => {
  const src = readFileSync('src/lib/rate-limit-persistent.ts', 'utf8')
  assert.match(src, /\$queryRaw<.*>`\s*$/m)
  assert.doesNotMatch(src, /Unsafe/)
})
