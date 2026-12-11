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
  assert.match(purchases, /findMany\(\{ where: \{ tenantId, isDeleted: false \} \}\)/)
  assert.match(purchases, /id: existingItem\.id,\s*tenantId,\s*isDeleted: false,\s*currentStock: existingItem\.currentStock,\s*purchasePrice: existingItem\.purchasePrice,\s*version: existingItem\.version/)
  assert.match(purchases, /const stockUpdate = await tx\.inventoryItem\.updateMany/)
  assert.match(purchases, /if \(stockUpdate\.count !== 1\)[\s\S]*PURCHASE_STOCK_CONFLICT/)
  assert.match(purchases, /version: \{ increment: 1 \}/)
  assert.match(purchases, /existingItem\.version \+= 1/)
  assert.doesNotMatch(purchases, /await tx\.inventoryItem\.update\(\{\s*where: \{ id: existingItem\.id \},\s*data: \{\s*currentStock: newStock/)
})
