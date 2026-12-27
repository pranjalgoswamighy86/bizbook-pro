import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateProductionValuation } from '../.test-build/production-valuation.js'

test('transfers consumed BOM cost into finished goods using weighted-average cost', () => {
  const result = calculateProductionValuation([
    { inventoryItemId: 'flour', quantityPerUnit: 2, purchasePrice: 10, currentStock: 100 },
    { inventoryItemId: 'sugar', quantityPerUnit: 1, purchasePrice: 20, currentStock: 50 },
  ], 5, { currentStock: 10, purchasePrice: 30 })

  assert.equal(result.totalProductionCost, 200)
  assert.deepEqual(result.ingredientChanges.map(row => [row.inventoryItemId, row.requiredQuantity, row.newStock, row.newValue]), [
    ['flour', 10, 90, 900],
    ['sugar', 5, 45, 900],
  ])
  assert.equal(result.finishedStock, 15)
  assert.equal(result.finishedValue, 500)
  assert.equal(result.finishedPurchasePrice, 33.333333)
})

test('aggregates duplicate BOM lines for the same raw material before stock mutation', () => {
  const result = calculateProductionValuation([
    { inventoryItemId: 'flour', quantityPerUnit: 1, purchasePrice: 12.5, currentStock: 20 },
    { inventoryItemId: 'flour', quantityPerUnit: 2, purchasePrice: 12.5, currentStock: 20 },
  ], 2, { currentStock: 0, purchasePrice: 0 })

  assert.equal(result.ingredientChanges.length, 1)
  assert.equal(result.ingredientChanges[0].requiredQuantity, 6)
  assert.equal(result.ingredientChanges[0].newStock, 14)
  assert.equal(result.totalProductionCost, 75)
  assert.equal(result.finishedValue, 75)
  assert.equal(result.finishedPurchasePrice, 37.5)
})

test('preserves total inventory valuation across raw-material conversion, subject to paise rounding', () => {
  const before = 100 * 10 + 50 * 20 + 10 * 30
  const result = calculateProductionValuation([
    { inventoryItemId: 'flour', quantityPerUnit: 2, purchasePrice: 10, currentStock: 100 },
    { inventoryItemId: 'sugar', quantityPerUnit: 1, purchasePrice: 20, currentStock: 50 },
  ], 5, { currentStock: 10, purchasePrice: 30 })
  const after = result.ingredientChanges.reduce((sum, row) => sum + row.newValue, 0) + result.finishedValue
  assert.equal(after, before)
})

test('rejects insufficient stock, invalid quantities and invalid costs', () => {
  assert.throws(() => calculateProductionValuation([
    { inventoryItemId: 'flour', quantityPerUnit: 3, purchasePrice: 10, currentStock: 2 },
  ], 1, { currentStock: 0, purchasePrice: 0 }), /PRODUCTION_INSUFFICIENT_STOCK/)
  assert.throws(() => calculateProductionValuation([
    { inventoryItemId: 'flour', quantityPerUnit: 0, purchasePrice: 10, currentStock: 2 },
  ], 1, { currentStock: 0, purchasePrice: 0 }), /PRODUCTION_VALUATION_INVALID/)
  assert.throws(() => calculateProductionValuation([], 1, { currentStock: 0, purchasePrice: -1 }), /PRODUCTION_VALUATION_INVALID/)
})

test('preserves fractional stock quantities beyond two decimal places', () => {
  const result = calculateProductionValuation([
    { inventoryItemId: 'milk', quantityPerUnit: 0.125, purchasePrice: 40, currentStock: 10 },
  ], 3, { currentStock: 0, purchasePrice: 0 })
  assert.equal(result.ingredientChanges[0].requiredQuantity, 0.375)
  assert.equal(result.ingredientChanges[0].newStock, 9.625)
  assert.equal(result.ingredientChanges[0].newValue, 385)
  assert.equal(result.finishedValue, 15)
})

test('transfers the change in rounded stock value for fractional production', () => {
  const first = calculateProductionValuation([
    { inventoryItemId: 'raw', quantityPerUnit: 0.5, purchasePrice: 0.01, currentStock: 1 },
  ], 1, { currentStock: 0, purchasePrice: 0 })

  assert.equal(first.ingredientChanges[0].newValue, 0.01)
  assert.equal(first.totalProductionCost, 0)
  assert.equal(first.finishedValue, 0)

  const second = calculateProductionValuation([
    { inventoryItemId: 'raw', quantityPerUnit: 0.5, purchasePrice: 0.01, currentStock: 0.5 },
  ], 1, { currentStock: first.finishedStock, purchasePrice: first.finishedPurchasePrice })

  assert.equal(second.ingredientChanges[0].newValue, 0)
  assert.equal(second.totalProductionCost, 0.01)
  assert.equal(second.finishedValue, 0.01)
})

test('rejects empty bills of materials and movements below stock precision', () => {
  const finished = { currentStock: 0, purchasePrice: 0 }
  const raw = { inventoryItemId: 'raw', quantityPerUnit: 1, purchasePrice: 10, currentStock: 1 }
  assert.throws(() => calculateProductionValuation([], 1, finished), /PRODUCTION_VALUATION_INVALID/)
  assert.throws(() => calculateProductionValuation([raw], 0.0000001, finished), /PRODUCTION_VALUATION_INVALID/)
  assert.throws(() => calculateProductionValuation([
    { ...raw, quantityPerUnit: 0.0000001 },
  ], 1, finished), /PRODUCTION_VALUATION_INVALID/)
})

test('rejects non-finite derived finished-stock values', () => {
  assert.throws(() => calculateProductionValuation([
    { inventoryItemId: 'raw', quantityPerUnit: 1, purchasePrice: 10, currentStock: 2 },
  ], 1, { currentStock: 1e308, purchasePrice: 1e308 }), /PRODUCTION_VALUATION_INVALID/)
})
