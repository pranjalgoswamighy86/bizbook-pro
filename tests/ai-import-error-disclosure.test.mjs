import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('AI Import API does not expose raw exceptions or internal provider details', () => {
  for (const safeCode of ['AI_IMPORT_REQUEST_FAILED', 'AI_IMPORT_APPLY_FAILED', 'AI_IMPORT_EXPORT_FAILED', 'LOCAL_AI_ANALYSIS_FAILED']) {
    assert.ok(route.includes(safeCode), `Missing safe error code: ${safeCode}`)
  }
  assert.ok(!route.includes('error.message'))
  assert.ok(!route.includes('parseError.message'))
  assert.ok(!route.includes('aiError.message'))
  assert.ok(!route.includes('err.message'))
  assert.ok(!route.includes('stack:'))
  assert.ok(!route.includes('error?.message'))
  assert.ok(!route.includes('String(error)'))
  assert.ok(route.includes("lastBatchError = 'AI response could not be validated'"))
})
