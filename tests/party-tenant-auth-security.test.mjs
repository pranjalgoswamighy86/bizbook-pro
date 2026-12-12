import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('party get-or-create and balance update require authenticated tenant access', () => {
  const route = readFileSync('src/app/api/parties/route.ts', 'utf8')
  const getOrCreateStart = route.indexOf("if (action === 'get-or-create')")
  const balanceStart = route.indexOf("if (action === 'update-balance')")
  const invalidActionStart = route.indexOf("return NextResponse.json({ error: 'Invalid action'", balanceStart)
  assert.ok(getOrCreateStart >= 0 && balanceStart > getOrCreateStart)
  const getOrCreate = route.slice(getOrCreateStart, balanceStart)
  const balance = route.slice(balanceStart, invalidActionStart)
  assert.ok(getOrCreate.includes("requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])"), 'get-or-create must authenticate, validate tenant membership, and require a permitted write role')
  assert.ok(getOrCreate.includes('tenantId: scopedTenantId'), 'get-or-create must use authenticated tenant for lookup and creation')
  assert.ok(getOrCreate.includes('where: { id: existing.id, tenantId: scopedTenantId, isDeleted: false }'), 'get-or-create updates must tenant and active scope')
  assert.ok(balance.includes("requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])"), 'balance update must authenticate, validate tenant membership, and require an administrator role')
  assert.ok(balance.includes('where: { name: normalizedPartyName, ...tenantScope }'), 'balance lookup must use authenticated tenant and active-record scope')
  assert.ok(balance.includes('const tenantScope = { tenantId: access.tenantId, isDeleted: false }'), 'all balance lookups must share authenticated tenant scope')
  assert.ok(balance.includes('where: { id: party.id, ...tenantScope }'), 'party balance write must be tenant scoped and active-record scoped')
  assert.ok(balance.includes('tx.party.updateMany('), 'party balance write must be conditional')
  assert.ok(balance.includes('tenantId: access.tenantId, isDeleted: false'), 'linked debtor and creditor lookups must tenant and active scope')
})

test('linked debtor and creditor sync writes enforce tenant and active-record scope', () => {
  const route = readFileSync('src/app/api/parties/route.ts', 'utf8')
  assert.ok(route.includes('where: { id: existingDebtor.id, tenantId, isDeleted: false }'))
  assert.ok(route.includes('where: { id: existingCreditor.id, tenantId, isDeleted: false }'))
})

test('party update allowlists editable fields and rechecks tenant ownership at write time', () => {
  const route = readFileSync('src/app/api/parties/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'update')")
  const end = route.indexOf("if (action === 'delete')", start)
  assert.ok(start >= 0 && end > start)
  const block = route.slice(start, end)

  const fieldMatch = block.match(/const mutableFields = \[([^\]]+)\] as const/)
  assert.ok(fieldMatch, 'update must use an explicit editable-field allowlist')
  const fields = [...fieldMatch[1].matchAll(/'([^']+)'/g)].map(match => match[1])
  assert.ok(fields.includes('name') && fields.includes('openingBalance'))
  for (const protectedField of ['tenantId', 'currentBalance', 'isDeleted', 'deletedAt', 'id']) {
    assert.ok(!fields.includes(protectedField), `update must not accept protected field: ${protectedField}`)
  }
  assert.ok(!block.includes('{ ...data }'), 'request data must not be spread into a database update')
  assert.ok(block.includes('where: { id, tenantId: access.tenantId, isDeleted: false }'), 'final party update must repeat tenant and active-state scope')
  assert.ok(block.includes('write.count !== 1'), 'a lost write-time ownership check must fail closed')
})

test('party delete atomically scopes Party, Debtor and Creditor soft-delete writes', () => {
  const route = readFileSync('src/app/api/parties/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'delete')")
  const end = route.indexOf("if (action === 'list')", start)
  assert.ok(start >= 0 && end > start)
  const block = route.slice(start, end)

  assert.ok(block.includes('db.$transaction(async (tx: any) =>'), 'related soft-deletes must share one transaction')
  assert.ok(block.includes('where: { id: debtor.id, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('where: { id, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes("throw new Error('PARTY_DELETE_CONFLICT')"), 'any failed conditional write must roll back the transaction')
})


test('party balance update uses one serializable transaction for atomic linked-ledger writes', () => {
  const route = readFileSync('src/app/api/parties/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'update-balance')")
  const end = route.indexOf("return NextResponse.json({ error: 'Invalid action'", start)
  assert.ok(start >= 0 && end > start)
  const block = route.slice(start, end)

  assert.ok(block.includes('db.$transaction(async (tx: any) =>'), 'Party and linked ledger writes must share one transaction')
  assert.ok(block.includes("{ isolationLevel: 'Serializable' }"), 'balance adjustments must be serializable')
  assert.ok(block.includes('data: { currentBalance: balanceChange }'), 'balances must use atomic increment/decrement operations')
  assert.ok(block.includes('tx.party.updateMany('), 'Party balance write must be conditional and tenant-scoped')
  assert.ok(block.includes('tx.debtor.updateMany('), 'Debtor balance write must be conditional and tenant-scoped')
  assert.ok(block.includes('tx.creditor.updateMany('), 'Creditor balance write must be conditional and tenant-scoped')
  assert.ok((block.match(/PARTY_BALANCE_CONFLICT/g) || []).length >= 4, 'any lost conditional write must abort the transaction')
  assert.ok(block.includes("status: 409"), 'concurrent balance conflicts must return HTTP 409')
})
