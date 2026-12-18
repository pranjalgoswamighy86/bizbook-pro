import test from 'node:test'
import assert from 'node:assert/strict'
import { buildEwbExtensionPayload, extendEwb, normalizeEwbValidityDate } from '../.test-build/ewb-integration.js'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/eway-bill/route.ts', 'utf8')

const valid = {
  vehicleNo: 'WB12AB1234',
  modeOfTransport: 'ROAD',
  fromPlace: 'Guwahati',
  fromState: '18',
  fromPincode: '781001',
  remainingDistance: 125,
  extensionReasonCode: 4,
  extensionRemarks: 'Transshipment delay',
}

test('NIC extension payload includes mandatory location, distance, reason and movement fields', () => {
  const payload = buildEwbExtensionPayload('123456789012', valid)
  assert.equal(payload.ewbNo, 123456789012)
  assert.equal(payload.fromState, 18)
  assert.equal(payload.fromPincode, 781001)
  assert.equal(payload.remainingDistance, 125)
  assert.equal(payload.extnRsnCode, 4)
  assert.equal(payload.extnRemarks, 'Transshipment delay')
  assert.equal(payload.consignmentStatus, 'M')
  assert.equal(payload.transitType, '')
  assert.equal(payload.transMode, '1')
})

test('in-transit extensions require a valid transit type and serialize NIC status T', () => {
  const payload = buildEwbExtensionPayload('123456789012', {
    ...valid, modeOfTransport: 'IN_TRANSIT', transitType: 'W',
  })
  assert.equal(payload.transMode, '5')
  assert.equal(payload.consignmentStatus, 'T')
  assert.equal(payload.transitType, 'W')
  assert.throws(() => buildEwbExtensionPayload('123456789012', {
    ...valid, modeOfTransport: 'IN_TRANSIT',
  }), /transit type/)
})

test('rail, air, ship and metro rail extensions require transport document details', () => {
  for (const mode of ['RAIL', 'AIR', 'SHIP', 'METRO_RAIL']) {
    assert.throws(() => buildEwbExtensionPayload('123456789012', {
      ...valid, modeOfTransport: mode,
    }), /Transport document number and date/)
  }
  const rail = buildEwbExtensionPayload('123456789012', {
    ...valid, modeOfTransport: 'RAIL', transDocNo: 'RR123', transDocDate: '2026-12-18',
  })
  assert.equal(rail.transMode, '2')
  assert.equal(rail.transDocDate, '18/12/2026')
  const railWithoutVehicle = buildEwbExtensionPayload('123456789012', {
    ...valid, vehicleNo: '', modeOfTransport: 'RAIL', transDocNo: 'RR123', transDocDate: '2026-12-18',
  })
  assert.equal('vehicleNo' in railWithoutVehicle, false)
})

test('invalid EWB extension input is rejected before provider submission', () => {
  assert.throws(() => buildEwbExtensionPayload('bad-ewb', valid), /12- or 14-digit/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, fromPincode: '12345' }), /six-digit PIN/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, fromState: 'XX' }), /state code/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, remainingDistance: 0 }), /positive whole number/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, extensionReasonCode: 3 }), /extension reason/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, extensionRemarks: '' }), /remarks/)
  assert.throws(() => buildEwbExtensionPayload('123456789012', { ...valid, vehicleNo: '' }), /vehicle number is required/)
  assert.equal(buildEwbExtensionPayload('123456789012', { ...valid, vehicleNo: 'ABC1234' }).vehicleNo, 'ABC1234')
  assert.throws(() => buildEwbExtensionPayload('123456789012', {
    ...valid, modeOfTransport: 'RAIL', transDocNo: 'RR123', transDocDate: '2026-02-30',
  }), /valid YYYY-MM-DD/)
})

test('API validates the full NIC extension payload and returns manual payload without falsely updating the sale', () => {
  const extend = route.slice(route.indexOf("if (action === 'extend')"), route.indexOf("// Action: status"))
  for (const field of ['fromPincode', 'extensionReasonCode', 'extensionRemarks', 'remainingDistance', 'transitType']) {
    assert.match(extend, new RegExp(field))
  }
  assert.match(extend, /mode === 'MANUAL'[\s\S]*?payload:/)
  assert.match(extend, /buildEwbExtensionPayload/)
  assert.match(extend, /ewayBillValidUpto: result\.ewbValidUpto/)
})

test('unconfigured GSP returns a complete manual extension payload without claiming success', async () => {
  const result = await extendEwb('123456789012', valid, null)
  assert.equal(result.success, false)
  assert.equal(result.mode, 'MANUAL')
  assert.equal(result.ewbPayload?.ewbNo, 123456789012)
  assert.equal(result.ewbPayload?.extnRsnCode, 4)
})

test('extended E-Way Bills remain active for another extension and cancellation', () => {
  const cancel = route.slice(route.indexOf("if (action === 'cancel')"), route.indexOf("if (action === 'extend')"))
  const extend = route.slice(route.indexOf("if (action === 'extend')"), route.indexOf("// Action: status"))
  assert.match(cancel, /\['GENERATED', 'EXTENDED'\]/)
  assert.match(extend, /\['GENERATED', 'EXTENDED'\]/)
  assert.doesNotMatch(extend, /distanceKm: extensionDetails\.remainingDistance/)
  assert.match(extend, /normalizeEwbValidityDate/)
  assert.match(cancel, /normalizeEwbValidityDate/)
  assert.match(extend, /8 \* 60 \* 60 \* 1000/)
  assert.match(extend, /remainingDistance > originalDistance/)
  assert.match(extend, /now < extensionWindowStart \|\| now > extensionWindowEnd/)
})

test('NIC validity timestamps are normalized from IST to UTC without host timezone dependence', () => {
  assert.equal(normalizeEwbValidityDate('18/12/2026 11:59:00 PM'), '2026-12-18T18:29:00.000Z')
  assert.equal(normalizeEwbValidityDate('18/12/2026 23:59:00'), '2026-12-18T18:29:00.000Z')
  assert.equal(normalizeEwbValidityDate('2026-12-18T23:59:00Z'), '2026-12-18T23:59:00.000Z')
  assert.equal(normalizeEwbValidityDate('2026-12-18'), '2026-12-17T18:30:00.000Z')
  assert.equal(normalizeEwbValidityDate('31/02/2026 11:00:00 PM'), null)
  assert.equal(normalizeEwbValidityDate('not-a-date'), null)
})
