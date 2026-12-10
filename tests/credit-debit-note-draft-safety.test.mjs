import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/modules/credit-debit-notes.tsx', 'utf8')

test('credit and debit note printouts are explicitly non-posting drafts', () => {
  assert.equal((source.match(/NOT POSTED/g) || []).length, 2)
  assert.ok(source.includes('Draft only — not posted'))
  assert.ok(source.includes('No accounting, stock, party-balance, GST-return, or IRP transaction was posted.'))
  assert.ok(source.includes('It is not a statutory credit note'))
  assert.ok(source.includes('It is not a statutory debit note'))
})

test('credit and debit note screen does not infer legal eligibility from invoice age', () => {
  assert.ok(!source.includes('isWithin24Hours'))
  assert.ok(!source.includes('within24h'))
  assert.ok(!source.includes('cannot be cancelled after 24 hours'))
  assert.ok(!source.includes('within 24 hours'))
})

test('printable HTML escapes tenant, party, invoice and GST identifiers', () => {
  assert.ok(source.includes('const escapeHtml ='))
  assert.ok(source.includes('${escapeHtml(tenant?.name)}'))
  assert.ok(source.includes('${escapeHtml(tenant.gstNumber)}'))
  assert.ok(source.includes('${escapeHtml(sale.invoiceNumber)}'))
  assert.ok(source.includes('${escapeHtml(sale.partyName)}'))
  assert.ok(source.includes('${escapeHtml(sale.partyGst)}'))
  assert.ok(source.includes('${escapeHtml(purchase.invoiceNumber)}'))
  assert.ok(source.includes('${escapeHtml(purchase.partyName)}'))
  assert.ok(source.includes('${escapeHtml(purchase.partyGst)}'))
})

test('GST amount is shown as informational and not added a second time to invoice total', () => {
  assert.ok(source.includes('GST component (informational; included above)'))
})
