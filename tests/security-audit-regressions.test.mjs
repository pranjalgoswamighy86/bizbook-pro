import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const read = (p) => readFileSync(p, 'utf8')
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`])

test('invoice print verifies the session token and tenant membership before rendering', () => {
  const src = read('src/app/invoice-print/[id]/route.ts')
  assert.match(src, /authenticateSessionToken\(cookie \|\| token\)/)
  assert.match(src, /requireTenantAccess\(auth\.userId, sale\.tenantId\)/)
  // The membership check must precede any use of the tenant/sale data.
  assert.ok(src.indexOf('requireTenantAccess(') < src.indexOf('db.tenant.findUnique'))
  assert.match(src, /status: auth\.status === 403 \? 403 : 401/)
})

test('requireAuth delegates to the shared token verifier (signature, user state, session version)', () => {
  const src = read('src/lib/api-helpers.ts')
  assert.match(src, /return authenticateSessionToken\(token\)/)
  const fn = src.slice(src.indexOf('export async function authenticateSessionToken'))
  for (const needle of ['verifySessionToken(token)', 'user.isDeleted', 'sessionVersion', 'user.isActive']) {
    assert.ok(fn.includes(needle), `missing ${needle}`)
  }
})

test('tenant routes never return encrypted GSP credential columns', () => {
  const src = read('src/app/api/tenants/route.ts')
  assert.equal((src.match(/omitTenantSecrets\(/g) || []).length, 3)
  assert.doesNotMatch(src, /NextResponse\.json\(\{ tenant(: updated)? \}\)/)
  const lib = read('src/lib/tenant-public.ts')
  for (const f of ['gspClientIdEnc', 'gspClientSecretEnc', 'gspUsernameEnc', 'gspPasswordEnc']) assert.ok(lib.includes(f))
})

test('every journal entry written from source goes through a balance guard', () => {
  const offenders = []
  for (const file of walk('src').filter((f) => /\.tsx?$/.test(f))) {
    const lines = read(file).split('\n')
    lines.forEach((line, i) => {
      if (!/\b(tx|db|rawDb|prisma)\.journalEntry\.create\(/.test(line)) return
      const window = lines.slice(Math.max(0, i - 80), i).join('\n')
      if (!/assertJEBalance|assertBalanced/.test(window)) offenders.push(`${file}:${i + 1}`)
    })
  }
  // Only the explicit, reviewed legacy reversal/mirror helpers may remain; everything else uses createBalancedJournalEntry.
  assert.deepEqual(offenders, [], `unguarded journalEntry.create: ${offenders.join(', ')}`)
})

test('createBalancedJournalEntry is used for expenses, payments, salary and TDS postings', () => {
  for (const f of ['src/app/api/expenses/route.ts', 'src/app/api/payments/route.ts', 'src/app/api/staff/route.ts', 'src/lib/tds-accounting.ts']) {
    const src = read(f)
    assert.match(src, /createBalancedJournalEntry\(tx,/, f)
    assert.doesNotMatch(src, /tx\.journalEntry\.create\(/, f)
  }
})

test('sale GST split reads persisted Place of Supply first', () => {
  for (const f of ['src/lib/sale-finalization.ts', 'src/app/api/sales/route.ts', 'src/app/api/einvoice/route.ts', 'src/app/api/eway-bill/route.ts']) {
    const src = read(f)
    assert.match(src, /placeOfSupply/, f)
    assert.doesNotMatch(src, /isInterStateSupply\(/, `${f} must not decide jurisdiction from GSTIN alone`)
  }
  const schema = read('prisma/schema.prisma')
  assert.match(schema, /placeOfSupply\s+String\?/)
  assert.match(schema, /model BatchAllocation/)
})

test('sale creation, edits and AI imports validate and preserve Place of Supply', () => {
  const sales = read('src/app/api/sales/route.ts')
  const imports = read('src/app/api/ai-import/route.ts')
  const ui = read('src/components/modules/sale-register.tsx')
  assert.match(ui, /Object\.entries\(STATE_CODES\)/)
  assert.match(ui, /placeOfSupply: form\.placeOfSupply/)
  assert.match(sales, /validateSaleGstJurisdiction\(access\.tenantId, data\)/)
  assert.match(sales, /validateSaleGstJurisdiction\(access\.tenantId, effectiveGstFacts\)/)
  assert.match(imports, /normalizePlaceOfSupply\(s\.placeOfSupply\)/)
  assert.match(imports, /placeOfSupply: created\.placeOfSupply/)
})

test('AI-imported cash sales are fully paid and imported discounts balance the journal', () => {
  const imports = read('src/app/api/ai-import/route.ts')
  assert.match(imports, /const isCashSale = partyName\.trim\(\)\.toLowerCase\(\) === 'cash'/)
  assert.match(imports, /const amountReceived = isCashSale \? roundTo2\(totalAmount\)/)
  assert.match(imports, /discountPercent,\s*amountReceived/)
  assert.match(imports, /discountPercent: created\.discountPercent/)
  assert.match(imports, /A received sale must record the full invoice amount as received/)
})

test('account and ledger reads use the verified tenant context', () => {
  const accounts = read('src/app/api/accounts/route.ts')
  const ledger = read('src/app/api/ledger/route.ts')
  assert.match(accounts, /where: \{ tenantId: access\.tenantId \}/)
  assert.match(ledger, /tenantId: access\.tenantId, isPosted: true/)
})

test('e-invoice and e-way bill generation reject unknown supply jurisdiction', () => {
  const einvoice = read('src/app/api/einvoice/route.ts')
  const eway = read('src/app/api/eway-bill/route.ts')
  assert.match(einvoice, /EINVOICE_PLACE_OF_SUPPLY_REQUIRED/)
  assert.match(eway, /EWB_PLACE_OF_SUPPLY_REQUIRED/)
  assert.doesNotMatch(einvoice, /interState === true/)
  assert.doesNotMatch(eway, /interState === true/)
})

test('batch allocation uses a PostgreSQL query lock before idempotency checks', () => {
  const src = read('src/lib/batch-allocation.ts')
  assert.match(src, /\$queryRaw`WITH lock_guard AS MATERIALIZED \(SELECT pg_advisory_xact_lock\(hashtextextended/)
  assert.ok(src.indexOf('pg_advisory_xact_lock') < src.indexOf('tx.batchAllocation.count'))
})

test('payroll validates all attendance days and policy rates', () => {
  const src = read('src/lib/payroll-calculation.ts')
  assert.match(src, /recordedDays > days/)
  assert.match(src, /PAYROLL_INVALID_POLICY_/)
  assert.match(src, /field.endsWith\('Rate'\)/)
})

test('statutory-fact migration is additive only', () => {
  const dir = readdirSync('prisma/migrations').find((d) => d.includes('gst_statutory_facts'))
  const sql = read(`prisma/migrations/${dir}/migration.sql`)
  assert.doesNotMatch(sql, /DROP\s|DELETE FROM|TRUNCATE|ALTER COLUMN|UPDATE "/i)
  assert.doesNotMatch(sql, /ADD COLUMN "[A-Za-z]+" [A-Z ]+ NOT NULL(?! DEFAULT)/)
})

test('PranBhai uses the local model only and falls back to a support ticket, never a hosted model', () => {
  const policy = read('src/lib/ai-provider-policy.ts')
  assert.match(policy, /Hosted AI providers are disabled/)
  const multi = read('src/lib/multi-ai.ts')
  assert.doesNotMatch(multi, /https:\/\/(api\.openai|api\.anthropic|generativelanguage|api\.groq|openrouter)/i)
  const chat = read('src/app/api/help-chat/route.ts')
  assert.match(chat, /Support fallback/)
  assert.doesNotMatch(chat, /openai|anthropic|gemini|groq|openrouter/i)
})

test('no source or generated index names competing accounting/ERP products', () => {
  // Names are assembled from char codes so this test file never contains them.
  const names = [
    [116, 97, 108, 108, 121], [122, 111, 104, 111], [113, 117, 105, 99, 107, 98, 111, 111, 107, 115],
    [118, 121, 97, 112, 97, 114], [120, 101, 114, 111], [102, 114, 101, 115, 104, 98, 111, 111, 107, 115],
    [110, 101, 116, 115, 117, 105, 116, 101], [107, 104, 97, 116, 97, 98, 111, 111, 107], [111, 100, 111, 111],
  ].map((c) => String.fromCharCode(...c))
  const pattern = new RegExp(`\\b(${names.join('|')})\\b`, 'i')
  const files = [
    'src/lib/gst-compliance-policy.ts', 'src/lib/ist-date.ts', 'src/lib/payroll-calculation.ts', 'src/lib/batch-allocation.ts',
    'src/lib/uom-conversion.ts', 'src/lib/notification-service.ts', 'src/lib/tenant-public.ts', 'src/lib/je-balance.ts',
    'scripts/audit-api-surface.mjs', 'docs/security/BIZBOOK_FULL_ERP_SECURITY_AUDIT_2026-12-20.md',
    'docs/PRANBHAI_2026_COMPLIANCE_AND_MODULES.md',
  ]
  for (const f of files) assert.doesNotMatch(read(f), pattern, f)
  const index = read('src/lib/bizbook-source-index.json')
  assert.doesNotMatch(index, pattern, 'generated knowledge index')
})

test('generated knowledge index contains no credentials, emails or phone numbers', () => {
  const index = read('src/lib/bizbook-source-index.json')
  assert.doesNotMatch(index, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/)
  assert.doesNotMatch(index, /-----BEGIN [A-Z ]*PRIVATE KEY-----/)
  assert.doesNotMatch(index, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/)
  assert.doesNotMatch(index, /(?<![\d.])[6-9]\d{9}(?![\d.])/)
})
