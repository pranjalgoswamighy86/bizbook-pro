import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/einvoice/route.ts', 'utf8')
const changelog = readFileSync('docs/INDIA_GST_COMPLIANCE_CHANGELOG_2026_2027.md', 'utf8')

test('RCMDOM and RCMIMP self-invoice requests fail closed instead of being misrouted as supplier invoices', () => {
  const start = route.indexOf("if (action === 'generate-purchase-payload')")
  const end = route.indexOf("if (action === 'update-purchase-status')", start)
  assert.ok(start >= 0 && end > start, 'purchase e-invoice action must exist')
  const block = route.slice(start, end)
  assert.ok(block.includes("documentPurpose === 'RCM_SELF_INVOICE'"))
  assert.ok(block.includes("['RCMDOM', 'RCMIMP'].includes(requestedSupplyType)"))
  assert.ok(block.includes("code: 'RCM_SELF_INVOICE_NOT_SUPPORTED'"))
  assert.ok(block.includes('status: 501'))
  assert.ok(block.indexOf('RCM_SELF_INVOICE_NOT_SUPPORTED') < block.indexOf('SUPPLIER_ISSUED_EINVOICE'))
})

test('PranBhai GST changelog records the 2027 RCM scope and current implementation gap', () => {
  assert.match(changelog, /RCMDOM/)
  assert.match(changelog, /RCMIMP/)
  assert.match(changelog, /1 January 2027/)
  assert.match(changelog, /does \*\*not\*\* yet implement recipient-generated RCMDOM or RCMIMP/)
  assert.match(changelog, /RCM_SELF_INVOICE_NOT_SUPPORTED/)
})
