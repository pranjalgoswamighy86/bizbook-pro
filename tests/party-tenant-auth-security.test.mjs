import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/parties/route.ts', 'utf8')

test('party get-or-create requires authenticated tenant access and scopes all party writes', () => {
  const start = route.indexOf("if (action === 'get-or-create')")
  const end = route.indexOf("if (action === 'update-balance')", start)
  assert.ok(start >= 0 && end > start)
  const block = route.slice(start, end)

  assert.match(block, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(block, /const scopedTenantId = access\.tenantId/)
  assert.match(block, /where: \{ name: normalizedName, tenantId: scopedTenantId, isDeleted: false \}/)
  assert.match(block, /where: \{ id: existing\.id, tenantId: scopedTenantId, isDeleted: false \}/)
  assert.match(block, /tenantId: scopedTenantId/)
  assert.match(block, /syncToDebtorCreditor\(\s*scopedTenantId/)
  assert.match(route, /where: \{ id: existingDebtor\.id, tenantId, isDeleted: false \}/)
  assert.match(route, /where: \{ id: existingCreditor\.id, tenantId, isDeleted: false \}/)
})

test('party update-balance authenticates tenant, validates input and scopes all ledger operations', () => {
  const start = route.indexOf("if (action === 'update-balance')")
  const end = route.indexOf("return NextResponse.json({ error: 'Invalid action'", start)
  assert.ok(start >= 0 && end > start)
  const block = route.slice(start, end)

  assert.match(block, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(block, /Number\.isFinite\(numericAmount\)/)
  assert.match(block, /direction !== 'increase' && direction !== 'decrease'/)
  assert.match(block, /where: \{ name: scopedPartyName, \.\.\.tenantScope \}/)
  assert.match(block, /where: \{ id: party\.id, \.\.\.tenantScope \}/)
  assert.match(block, /where: \{ id: debtor\.id, \.\.\.tenantScope \}/)
  assert.match(block, /where: \{ id: creditor\.id, \.\.\.tenantScope \}/)
})
