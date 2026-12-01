import test from 'node:test'
import assert from 'node:assert/strict'
import { retrieveKnowledge, formatKnowledgeHits } from '../.test-build/bizbook-source-retrieval.js'

const chunks = [
  { path: 'src/app/api/sales/route.ts', title: 'Sales API', startLine: 10, endLine: 20, text: 'Sale invoice updates validate tenant ownership and confirm stock before posting.' },
  { path: 'src/lib/gst-utils.ts', title: 'GST utilities', startLine: 4, endLine: 12, text: 'GSTIN checksum and local validation; does not call government registration lookup.' },
  { path: 'docs/inventory.md', title: 'Inventory guide', startLine: 1, endLine: 8, text: 'Stock adjustment workflows and inventory balance reconciliation.' },
]

test('retrieves passages matching question terms and path relevance', () => {
  const hits = retrieveKnowledge('sales invoice stock posting', chunks, 3, 3000)
  assert.equal(hits[0].path, 'src/app/api/sales/route.ts')
})

test('caps retrieval count and character budget', () => {
  const hits = retrieveKnowledge('inventory GST sales invoice', chunks, 2, 400)
  assert.ok(hits.length <= 2)
  assert.ok(hits.reduce((sum, hit) => sum + hit.text.length + hit.path.length + 80, 0) <= 400)
})

test('formats source path and line evidence and has safe no-hit response', () => {
  const hits = retrieveKnowledge('sales invoice stock posting', chunks)
  assert.match(formatKnowledgeHits(hits), /Source: src\/app\/api\/sales\/route.ts \(lines 10-20\)/)
  assert.match(formatKnowledgeHits([]), /Do not guess/)
})
