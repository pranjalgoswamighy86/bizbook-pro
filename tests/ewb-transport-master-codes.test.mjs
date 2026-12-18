import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TRANSPORT_MODE, formatEwbTransportDocumentDate, buildEwbDirectPayload } from '../.test-build/ewb-integration.js'

test('E-Way Bill transport modes match the current GSTN master codes', () => {
  assert.deepEqual(TRANSPORT_MODE, {
    ROAD: '1',
    RAIL: '2',
    AIR: '3',
    SHIP: '4',
    IN_TRANSIT: '5',
    METRO_RAIL: '6',
  })
})

test('E-Way Bill transport document dates are serialized in NIC DD/MM/YYYY format', () => {
  assert.equal(formatEwbTransportDocumentDate('2026-12-18'), '18/12/2026')
  assert.equal(formatEwbTransportDocumentDate('18/12/2026'), '18/12/2026')
  assert.equal(formatEwbTransportDocumentDate(''), '')
  assert.equal(formatEwbTransportDocumentDate(null), '')
})

test('direct E-Way Bill payload separates taxable value from invoice value', () => {
  const payload = buildEwbDirectPayload({
    invoiceNumber: 'INV-001',
    invoiceDate: '18/12/2026',
    partyName: 'Customer',
    totalAmount: 1180,
    supplierGstin: '18ABCDE1234F1Z5',
    supplierName: 'Supplier',
    supplierStateCode: '18',
    items: [{ hsnCode: '12345678', name: 'Item', quantity: 1, unit: 'PCS', taxableValue: 1000, gstRate: 18 }],
  }, { modeOfTransport: TRANSPORT_MODE.RAIL, distanceKm: 20, transDocNo: 'RR-123', transDocDate: '2026-12-18' })
  assert.equal(payload.totalValue, '1000.00')
  assert.equal(payload.totInvValue, '1180.00')
  assert.equal(payload.transDocDate, '18/12/2026')
})

test('sale UI exposes the official numeric transport mode values', () => {
  const source = readFileSync('src/components/modules/sale-register.tsx', 'utf8')
  for (const [code, label] of [
    ['1', 'Road'],
    ['2', 'Rail'],
    ['3', 'Air'],
    ['4', 'Ship'],
    ['5', 'In transit'],
    ['6', 'Metro Rail'],
  ]) {
    assert.ok(source.includes(`<SelectItem value="${code}">${label}</SelectItem>`))
  }
  assert.match(source, /\['2', '3', '4', '6'\]\.includes\(ewbModeOfTransport\)/)
  assert.match(source, /Transport document required/)
})

test('E-Way Bill API validates non-road document details and document dates', () => {
  const source = readFileSync('src/app/api/eway-bill/route.ts', 'utf8')
  assert.ok(source.includes('const requiresTransportDocument = [TRANSPORT_MODE.RAIL, TRANSPORT_MODE.AIR, TRANSPORT_MODE.SHIP, TRANSPORT_MODE.METRO_RAIL]'))
  assert.match(source, /Transport document number and date are required/)
  assert.match(source, /transportDocumentNumber\.length > 15/)
  assert.match(source, /valid YYYY-MM-DD date/)
  const slash = String.fromCharCode(92)
  assert.ok(source.includes('if (!/^' + slash + 'd{4}-' + slash + 'd{2}-' + slash + 'd{2}$/.test'), 'date format validator must match digits')
})

test('Metro Rail production API requests are routed to manual portal submission', () => {
  const source = readFileSync('src/lib/ewb-integration.ts', 'utf8')
  assert.equal((source.match(/config\?\.irpEnv === 'production' && transporter\.modeOfTransport === TRANSPORT_MODE\.METRO_RAIL/g) || []).length, 2)
  assert.match(source, /Metro Rail is not confirmed for production GSP API submission yet/)
})
