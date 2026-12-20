import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const aiImport = readFileSync(new URL('../src/app/api/ai-import/route.ts', import.meta.url), 'utf8')
const purchases = readFileSync(new URL('../src/app/api/purchases/route.ts', import.meta.url), 'utf8')

test('AI-import purchase stock uses tenant-scoped optimistic concurrency', () => {
  assert.match(aiImport, /id: existingItem\.id,\s*tenantId,\s*isDeleted: false,\s*currentStock: existingItem\.currentStock/)
  assert.match(aiImport, /const changed = await tx\.inventoryItem\.updateMany/)
  assert.match(aiImport, /if \(changed\.count !== 1\)[\s\S]*PURCHASE_STOCK_CONFLICT/)
  assert.match(aiImport, /purchasePrice: existingItem\.purchasePrice,[\s\S]*version: existingItem\.version/)
  assert.match(aiImport, /version: \{ increment: 1 \}/)
  assert.doesNotMatch(aiImport, /await tx\.inventoryItem\.update\(\{\s*where: \{ id: existingItem\.id \},\s*data: \{\s*currentStock: newStock/)
})

test('regular purchase creation rejects stale inventory snapshots', () => {
  const inventoryReadStart = purchases.indexOf('const allItems = await tx.inventoryItem.findMany({')
  assert.notEqual(inventoryReadStart, -1)
  const inventoryReadEnd = purchases.indexOf('\n        })', inventoryReadStart)
  assert.notEqual(inventoryReadEnd, -1)
  const inventoryRead = purchases.slice(inventoryReadStart, inventoryReadEnd)
  assert.match(inventoryRead, /where: \{ tenantId, isDeleted: false \}/)
  for (const field of ['id', 'name', 'currentStock', 'purchasePrice', 'version']) {
    assert.ok(inventoryRead.includes(field + ': true'), 'missing selected field: ' + field)
  }
  assert.match(purchases, /id: existingItem\.id,\s*tenantId,\s*isDeleted: false,\s*currentStock: existingItem\.currentStock,\s*purchasePrice: existingItem\.purchasePrice,\s*version: existingItem\.version/)
  assert.match(purchases, /const stockUpdate = await tx\.inventoryItem\.updateMany/)
  assert.match(purchases, /if \(stockUpdate\.count !== 1\)[\s\S]*PURCHASE_STOCK_CONFLICT/)
  assert.match(purchases, /version: \{ increment: 1 \}/)
  assert.match(purchases, /existingItem\.version \+= 1/)
  assert.doesNotMatch(purchases, /await tx\.inventoryItem\.update\(\{\s*where: \{ id: existingItem\.id \},\s*data: \{\s*currentStock: newStock/)
})
