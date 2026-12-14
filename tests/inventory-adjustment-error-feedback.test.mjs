import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const ui = readFileSync('src/components/modules/inventory.tsx', 'utf8')
const start = ui.indexOf('const handleAdjustStock = async () => {')
const end = ui.indexOf('// Product/BOM handlers', start)
const handler = ui.slice(start, end)

test('inventory adjustment validates quantity and displays server errors instead of failing silently', () => {
  assert.ok(handler.includes('Number.isFinite(adjustQty)'))
  assert.ok(handler.includes("title: 'Stock adjustment failed'"))
  assert.ok(handler.includes('typeof payload.error === \'string\' ? payload.error'))
  assert.ok(handler.includes("variant: 'destructive'"))
  assert.ok(handler.includes('Could not reach the server'))
})

test('inventory adjustment closes and refreshes only after a successful response', () => {
  assert.ok(handler.includes('if (!res.ok)'))
  assert.ok(handler.indexOf('if (!res.ok)') < handler.indexOf('setShowAdjust(false)'))
  assert.ok(handler.includes('setAdjustQty(0)'))
  assert.ok(handler.includes('await fetchItems()'))
})
