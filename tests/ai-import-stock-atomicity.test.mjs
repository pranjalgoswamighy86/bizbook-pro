import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync(new URL('../src/app/api/ai-import/route.ts', import.meta.url), 'utf8')

test('AI-import BOM deductions are tenant-scoped and atomic', () => {
  assert.match(route, /where: \{ id: ingredient\.inventoryItemId, tenantId, isDeleted: false \}/)
  assert.match(route, /currentStock: \{ gte: qtyNeeded \}/)
  assert.match(route, /currentStock: \{ decrement: qtyNeeded \}/)
  assert.match(route, /if \(changed\.count !== 1\)/)
})

test('AI-import sale deductions are conditional database updates, not stale read-write replacements', () => {
  assert.match(route, /where: \{ id: existingItem\.id, tenantId, isDeleted: false, currentStock: \{ gte: qty \} \}/)
  assert.match(route, /currentStock: \{ decrement: qty \}/)
  assert.match(route, /if \(changed\.count !== 1\)/)
  assert.doesNotMatch(route, /const newStock = existingItem\.currentStock - qty/)
})

test('AI-import fails closed when a BOM ingredient is missing, deleted, or outside the tenant', () => {
  assert.match(route, /if \(!rawItem\) \{[\s\S]*BOM ingredient[\s\S]*aborted safely/)
})
