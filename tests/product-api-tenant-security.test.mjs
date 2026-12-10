import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/products/route.ts', 'utf8')

test('product cost endpoint authenticates and scopes product lookup by tenant', () => {
  const route = source.slice(source.indexOf("if (action === 'get-cost')"))
  assert.match(route, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(route, /findFirst\(\{\s*where: \{ id: productId, tenantId: access\.tenantId, isDeleted: false \}/)
})

test('product update and soft-delete writes enforce tenant ownership', () => {
  assert.match(source, /product\.updateMany\(\{\s*where: \{ id, tenantId: access\.tenantId, isDeleted: false \}/)
  assert.match(source, /product\.updateMany\(\{ where: \{ id, tenantId: access\.tenantId, isDeleted: false \}/)
})

test('production refuses BOM inventory references from another tenant or deleted items', () => {
  assert.match(source, /ingredient\s*=>\s*ingredient\.inventoryItem\.tenantId !== access\.tenantId\s*\|\|\s*ingredient\.inventoryItem\.isDeleted/)
  assert.match(source, /if \(invalidIngredient\) throw new Error\('PRODUCTION_BOM_INVALID_INVENTORY'\)/)
})
