import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const updateStart = source.indexOf("// UPDATE SALE")
const deleteStart = source.indexOf("// DELETE SALE (soft-delete)", updateStart)
const updateBlock = source.slice(updateStart, deleteStart)
const deleteBlock = source.slice(deleteStart)

test('sale edits reverse and reapply finished-goods stock without touching BOM ingredients', () => {
  assert.ok(updateStart >= 0 && deleteStart > updateStart, 'sale update and delete sections must exist')
  assert.match(updateBlock, /Restore the finished product \/ raw material itself/)
  assert.match(updateBlock, /Deduct the finished product \/ raw material itself/)
  assert.match(updateBlock, /currentStock: \{ increment: restoreQty \}/)
  assert.match(updateBlock, /currentStock: \{ decrement: consumeQty \}/)
  assert.doesNotMatch(updateBlock, /tx\.product\.findFirst/)
  assert.doesNotMatch(updateBlock, /ingredient\.inventoryItemId/)
})

test('sale deletion restores only the sold inventory item, not historical BOM consumption', () => {
  assert.match(deleteBlock, /Restore the finished product \/ raw material itself/)
  assert.match(deleteBlock, /currentStock: newStock/)
  assert.doesNotMatch(deleteBlock, /tx\.product\.findFirst/)
  assert.doesNotMatch(deleteBlock, /ingredient\.inventoryItemId/)
})
