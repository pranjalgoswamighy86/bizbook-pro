import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync(new URL('../src/app/api/ai-import/route.ts', import.meta.url), 'utf8')

test('AI-import sales decrement finished-goods stock atomically without consuming BOM ingredients again', () => {
  assert.match(route, /production already consumed the BOM; sale\/import must only decrement[\s\S]*finished-goods inventory item/)
  assert.match(route, /where: \{ id: existingItem\.id, tenantId, isDeleted: false, currentStock: \{ gte: qty \} \}/)
  assert.match(route, /currentStock: \{ decrement: qty \}/)
  assert.match(route, /if \(changed\.count !== 1\)/)
  assert.doesNotMatch(route, /rawItem\.inventoryItemId/)
  assert.doesNotMatch(route, /currentStock: \{ decrement: qtyNeeded \}/)
})

test('AI-import sale deductions are conditional database updates, not stale read-write replacements', () => {
  assert.match(route, /where: \{ id: existingItem\.id, tenantId, isDeleted: false, currentStock: \{ gte: qty \} \}/)
  assert.match(route, /currentStock: \{ decrement: qty \}/)
  assert.match(route, /if \(changed\.count !== 1\)/)
  assert.doesNotMatch(route, /const newStock = existingItem\.currentStock - qty/)
})
