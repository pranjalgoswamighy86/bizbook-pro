import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/modules/gst-reports.tsx', 'utf8')

test('purchase GST is never presented as verified ITC without reconciliation', () => {
  assert.ok(source.includes('const itc = null'))
  assert.ok(source.includes('netGstPayable = null'))
  assert.ok(source.includes('itcClaimed: null'))
  assert.ok(source.includes("itcStatus: 'NOT_RECONCILED'"))
  assert.ok(source.includes('purchaseGstUnverified: summary.purchaseGst'))
  assert.ok(source.includes('Verified ITC'))
  assert.ok(source.includes('Not verified'))
  assert.ok(source.includes('GSTR-2B/IMS and eligibility not reconciled'))
  assert.ok(!source.includes('const itc = roundTo2(purchaseGst)'))
  assert.ok(!source.includes('salesGst - itc'))
})

test('annual report does not infer tax liability, paid tax or carried-forward ITC from purchases', () => {
  assert.ok(source.includes('netTaxPayable: null'))
  assert.ok(source.includes('totalTaxPaid: null'))
  assert.ok(source.includes('itcCarriedForward: null'))
  assert.ok(source.includes('lateFee: null, interest: null, penalty: null'))
  assert.ok(source.includes('purchaseGstIgstUnverified'))
  assert.ok(source.includes('Purchase GST summary (not verified ITC)'))
  assert.ok(source.includes('Net Tax Payable</p>'))
  assert.ok(source.includes('Not calculated'))
  assert.ok(source.includes('place of supply'))
  assert.ok(source.includes("sale.invoiceStatus === 'CONFIRMED'"))
  assert.equal((source.match(/sale\.invoiceStatus === 'CONFIRMED'/g) || []).length, 2)
})
