import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/products/route.ts', 'utf8')
const start = source.indexOf("if (action === 'produce')")
const end = source.indexOf('// GET-COST', start)
const block = source.slice(start, end)

test('BOM production validates a finite positive quantity and tenant-owned product', () => {
  assert.match(block, /Number\.isFinite\(productionQuantity\)/)
  assert.match(block, /productionQuantity <= 0/)
  assert.match(block, /where: \{ id: productId, tenantId: access\.tenantId, isDeleted: false \}/)
  assert.match(block, /PRODUCTION_BOM_INVALID_INVENTORY/)
})

test('BOM production deducts raw materials with conditional tenant-scoped atomic updates', () => {
  assert.match(block, /db\.\$transaction\(async \(tx\)/)
  assert.match(block, /isolationLevel: 'Serializable'/)
  assert.match(block, /currentStock: snapshot\.inventoryItem\.currentStock/)
  assert.match(block, /purchasePrice: snapshot\.inventoryItem\.purchasePrice/)
  assert.match(block, /version: snapshot\.inventoryItem\.version/)
  assert.match(block, /currentStock: change\.newStock/)
  assert.match(block, /version: \{ increment: 1 \}/)
  assert.match(block, /tenantId: access\.tenantId/)
  assert.match(block, /PRODUCTION_STOCK_CONFLICT/)
})

test('BOM production rolls back if finished-product inventory is missing or concurrent', () => {
  assert.match(block, /PRODUCTION_FINISHED_ITEM_MISSING/)
  assert.match(block, /currentStock: finishedItem\.currentStock/)
  assert.match(block, /currentStock: valuation\.finishedStock/)
  assert.match(block, /purchasePrice: valuation\.finishedPurchasePrice/)
  assert.match(block, /finishedStock\.count !== 1/)
  assert.match(block, /No stock was changed; please retry/)
})

test('BOM production does not use non-transactional direct stock writes', () => {
  assert.doesNotMatch(block, /await db\.inventoryItem\.update\(/)
  assert.match(block, /tx\.inventoryItem\.updateMany\(/)
})
