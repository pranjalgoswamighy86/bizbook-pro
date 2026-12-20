import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveSupplyJurisdiction, isInterStateForSale, normalizePlaceOfSupply, einvoiceObligation,
  isWithinReportingWindow, ewayBillRequirement, validateOptionalShipTo, validateHsnSac,
  aggregateAatoByPan, panFromGstin, EWB_MANDATORY_ABOVE_INR,
} from '../.test-build/gst-compliance-policy.js'

const SUPPLIER = '27AABCU9603R1ZM' // state 27, structure only

test('persisted Place of Supply decides inter-state, not the buyer GSTIN', () => {
  // Buyer GSTIN is state 27 (same state) but goods are delivered/supplied in state 29.
  const j = resolveSupplyJurisdiction({ supplierGstin: SUPPLIER, placeOfSupply: '29', buyerGstin: '27AAACB1234C1Z5' })
  assert.equal(j.interState, true)
  assert.equal(j.source, 'PERSISTED_PLACE_OF_SUPPLY')
  // Buyer GSTIN is another state but Place of Supply is the supplier state: intra-state.
  assert.equal(isInterStateForSale({ supplierGstin: SUPPLIER, placeOfSupply: '27', buyerGstin: '29AAACB1234C1Z5' }), false)
})

test('historic sales without a persisted Place of Supply keep the legacy GSTIN result', () => {
  const j = resolveSupplyJurisdiction({ supplierGstin: SUPPLIER, placeOfSupply: null, buyerGstin: '29AAACB1234C1Z5' })
  assert.equal(j.interState, true)
  assert.equal(j.source, 'LEGACY_BUYER_GSTIN')
})

test('missing facts are undetermined and never treated as inter-state', () => {
  const j = resolveSupplyJurisdiction({ supplierGstin: SUPPLIER })
  assert.equal(j.interState, null)
  assert.equal(j.source, 'UNDETERMINED')
  assert.equal(isInterStateForSale({ supplierGstin: SUPPLIER }), false)
})

test('Place of Supply must be a real GST state code', () => {
  assert.equal(normalizePlaceOfSupply('27'), '27')
  assert.equal(normalizePlaceOfSupply('27-Maharashtra'), '27')
  assert.equal(normalizePlaceOfSupply('27-Fake State'), null)
  assert.equal(normalizePlaceOfSupply('27000'), null)
  assert.equal(normalizePlaceOfSupply('27abc'), null)
  assert.equal(normalizePlaceOfSupply('99'), null)
  assert.equal(normalizePlaceOfSupply('7'), null)
  assert.equal(normalizePlaceOfSupply(27), null)
})

test('e-invoice applicability uses PAN-level AATO of 5 crore or more', () => {
  assert.equal(einvoiceObligation(4_99_99_999).applicable, false)
  assert.equal(einvoiceObligation(5_00_00_000).applicable, true)
  assert.equal(einvoiceObligation(5_00_00_001).applicable, true)
  assert.equal(einvoiceObligation(null).applicable, null)
  assert.equal(einvoiceObligation(Number.NaN).applicable, null)
})

test('PAN aggregation sums every registration under the same PAN only', () => {
  const total = aggregateAatoByPan('AABCU9603R', [
    { pan: 'AABCU9603R', aato: 3_00_00_000 },
    { pan: 'AABCU9603R', aato: 2_50_00_000 },
    { pan: 'ZZZZZ9999Z', aato: 9_00_00_000 },
  ])
  assert.equal(total, 5_50_00_000)
  assert.equal(einvoiceObligation(total).applicable, true)
  assert.equal(panFromGstin(SUPPLIER), 'AABCU9603R')
  assert.equal(panFromGstin('short'), null)
})

test('30-day reporting window applies separately at 10 crore and above', () => {
  assert.equal(einvoiceObligation(9_99_99_999).reportingWindowDays, null)
  assert.equal(einvoiceObligation(10_00_00_000).reportingWindowDays, 30)
  const now = new Date('2026-06-30T00:00:00Z')
  assert.equal(isWithinReportingWindow(new Date('2026-05-31T00:00:00Z'), now, 30), true)
  assert.equal(isWithinReportingWindow(new Date('2026-05-30T23:00:00Z'), now, 30), false)
  assert.equal(isWithinReportingWindow(new Date('2020-01-01T00:00:00Z'), now, null), true)
  assert.equal(isWithinReportingWindow(new Date('2026-07-01T00:00:00Z'), now, 30), false)
  assert.equal(isWithinReportingWindow(new Date('invalid'), now, null), false)
  assert.equal(isWithinReportingWindow(new Date('2026-06-01T00:00:00Z'), new Date('invalid'), null), false)
})

test('e-way bill: mandatory above 50,000, voluntary at or below, never blocked', () => {
  assert.equal(EWB_MANDATORY_ABOVE_INR, 50000)
  assert.deepEqual(ewayBillRequirement(50001).mandatory, true)
  const at = ewayBillRequirement(50000)
  assert.equal(at.mandatory, false)
  assert.equal(at.allowed, true)
  assert.equal(at.voluntary, true)
  assert.equal(ewayBillRequirement(100).allowed, true)
  assert.equal(ewayBillRequirement(-1).allowed, false)
})

test('Ship-To is optional but must be complete when supplied', () => {
  assert.deepEqual(validateOptionalShipTo(undefined), { valid: true, provided: false })
  assert.deepEqual(validateOptionalShipTo({ name: '  ', address: '' }), { valid: true, provided: false })
  assert.equal(validateOptionalShipTo({ name: 'Depot', address: 'Road 1' }).valid, false)
  assert.equal(validateOptionalShipTo({ name: 'Depot', address: 'Road 1', pin: '560001', stateCode: '29' }).valid, true)
  assert.equal(validateOptionalShipTo({ name: 'Depot', address: 'Road 1', pin: '060001', stateCode: '29' }).valid, false)
  assert.equal(validateOptionalShipTo({ name: 'Depot', address: 'Road 1', pin: '560001', stateCode: '99' }).valid, false)
})

test('HSN and SAC validation', () => {
  assert.equal(validateHsnSac('998314', { isService: true }).valid, true)
  assert.equal(validateHsnSac('8314', { isService: true }).valid, false)
  assert.equal(validateHsnSac('1234', { isService: false }).valid, true)
  assert.equal(validateHsnSac('12', { isService: false }).valid, false)
  assert.equal(validateHsnSac('1234', { isService: false, panAato: 6_00_00_000 }).valid, false)
  assert.equal(validateHsnSac('123456', { isService: false, panAato: 6_00_00_000 }).valid, true)
  assert.equal(validateHsnSac('', { isService: false }).valid, false)
})
