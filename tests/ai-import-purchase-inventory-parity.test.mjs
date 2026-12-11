import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const start = source.indexOf('async function syncInventoryForImportedPurchase')
const end = source.indexOf('/** Keep import-side customer/supplier', start)
const block = source.slice(start, end)

test('AI-import purchase prefers exact item names and only uses an unambiguous HSN fallback', () => {
  assert.ok(start >= 0 && end > start)
  assert.match(block, /name: \{ equals: item\.name \}/)
  assert.match(block, /const hsnMatches = !exactNameMatch && item\.hsn/)
  assert.match(block, /take: 2/)
  assert.match(block, /hsnMatches\.length === 1/)
  assert.doesNotMatch(block, /OR: \[\{ name:/)
})

test('AI-imported new purchase stock uses the same default item classification as live purchases', () => {
  assert.match(block, /itemType: 'RAW_MATERIAL'/)
  assert.doesNotMatch(block, /itemType: 'FINISHED_PRODUCT'/)
})
