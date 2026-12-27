import test from 'node:test'
import assert from 'node:assert/strict'
import { convertToBaseUnit } from '../.test-build/uom-conversion.js'

const factors = [{ fromUnit: 'BOX', toUnit: 'PCS', factor: 12 }, { fromUnit: 'KG', toUnit: 'G', factor: 1000 }]

test('same unit is returned unchanged (rounded to 3 decimals)', () => {
  assert.equal(convertToBaseUnit(2.12345, 'pcs', 'PCS', factors), 2.123)
})

test('declared factors convert in both directions', () => {
  assert.equal(convertToBaseUnit(3, 'box', 'pcs', factors), 36)
  assert.equal(convertToBaseUnit(24, 'pcs', 'box', factors), 2)
  assert.equal(convertToBaseUnit(1.5, 'kg', 'g', factors), 1500)
})

test('undeclared conversions and invalid quantities are rejected, never guessed', () => {
  assert.throws(() => convertToBaseUnit(1, 'LTR', 'PCS', factors), /UOM_CONVERSION_UNDEFINED/)
  assert.throws(() => convertToBaseUnit(-1, 'BOX', 'PCS', factors), /UOM_INVALID_QUANTITY/)
  assert.throws(() => convertToBaseUnit(1, 'BOX', 'PCS', [{ fromUnit: 'BOX', toUnit: 'PCS', factor: 0 }]), /UOM_CONVERSION_UNDEFINED/)
})

test('positive quantities cannot silently round to zero or overflow', () => {
  assert.throws(() => convertToBaseUnit(0.0004, 'PCS', 'PCS', factors), /UOM_QUANTITY_BELOW_PRECISION/)
  assert.throws(() => convertToBaseUnit(1, 'PCS', 'BOX', [{ fromUnit: 'BOX', toUnit: 'PCS', factor: 1000000 }]), /UOM_QUANTITY_BELOW_PRECISION/)
  assert.throws(() => convertToBaseUnit(1e308, 'BOX', 'PCS', factors), /UOM_INVALID_QUANTITY/)
  assert.equal(convertToBaseUnit(0, 'BOX', 'PCS', factors), 0)
})
