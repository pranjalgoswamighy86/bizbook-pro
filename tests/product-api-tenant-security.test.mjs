import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/products/route.ts', 'utf8')

test('product cost endpoint authenticates and scopes product lookup by tenant', () => {
  const route = source.slice(source.indexOf("if (action === 'get-cost')"))
  assert.match(route, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(route, /findFirst\(\{\s*where: \{ id: productId, tenantId: access\.tenantId, isDeleted: false \}/)
})

test('product update and soft-delete writes enforce tenant ownership inside transactions', () => {
  const scopedWrites = source.match(/product\\.updateMany\\(\\{\\s*where: \\{ id, tenantId: access\\.tenantId, isDeleted: false \\}/g) || []
  assert.equal(scopedWrites.length, 2, 'both product update and soft-delete must use tenant-scoped conditional writes')
  assert.match(source, /db\\.\\$transaction\\(async \\(tx\\) =>/)
  assert.match(source, /tx\\.product\\.updateMany/)
})

test('production refuses BOM inventory references from another tenant or deleted items', () => {
  assert.match(source, /ingredient\s*=>\s*ingredient\.inventoryItem\.tenantId !== access\.tenantId\s*\|\|\s*ingredient\.inventoryItem\.isDeleted/)
  assert.match(source, /if \(invalidIngredient\) throw new Error\('PRODUCTION_BOM_INVALID_INVENTORY'\)/)
})


test('BOM create and update reject invalid, deleted, or cross-tenant ingredient references', () => {
  assert.match(source, /async function hasOnlyTenantIngredients\(ingredients: unknown, tenantId: string\)/)
  assert.match(source, /id: \{ in: uniqueIds \}, tenantId, isDeleted: false/)
  assert.match(source, /!await hasOnlyTenantIngredients\(data\.ingredients, access\.tenantId\)/)
  assert.match(source, /data\.ingredients !== undefined && !await hasOnlyTenantIngredients\(data\.ingredients, access\.tenantId\)/)
  assert.match(source, /Every BOM ingredient must have a valid positive quantity and belong to the selected business/)
})

test('cost calculation refuses legacy cross-tenant or deleted BOM references', () => {
  const route = source.slice(source.indexOf("if (action === 'get-cost')"))
  assert.match(route, /tenantId: true, isDeleted: true/)
  assert.match(route, /ing\.inventoryItem\.tenantId !== access\.tenantId \|\| ing\.inventoryItem\.isDeleted/)
  assert.match(route, /status: 409/)
})
