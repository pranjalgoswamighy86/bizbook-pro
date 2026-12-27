import { roundTo2 } from './gst-utils'

export interface ProductionIngredientSnapshot {
  inventoryItemId: string
  quantityPerUnit: number
  purchasePrice: number
  currentStock: number
}

export interface ProductionStockChange {
  inventoryItemId: string
  requiredQuantity: number
  newStock: number
  newValue: number
}

export interface ProductionValuation {
  ingredientChanges: ProductionStockChange[]
  finishedStock: number
  finishedValue: number
  finishedPurchasePrice: number
  totalProductionCost: number
}

const roundMoney = roundTo2
const roundQuantity = (value: number): number => Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000
const roundUnitCost = (value: number): number => Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000

/**
 * Transfers the BOM's consumed raw-material cost into finished-goods stock.
 * Duplicate BOM rows for the same raw item are aggregated before any writes.
 */
export function calculateProductionValuation(
  ingredients: ProductionIngredientSnapshot[],
  productionQuantity: number,
  finished: { currentStock: number; purchasePrice: number },
): ProductionValuation {
  if (!ingredients.length || !Number.isFinite(productionQuantity) || productionQuantity <= 0) {
    throw new Error('PRODUCTION_VALUATION_INVALID')
  }
  if (!Number.isFinite(finished.currentStock) || finished.currentStock < 0 ||
      !Number.isFinite(finished.purchasePrice) || finished.purchasePrice < 0) {
    throw new Error('PRODUCTION_VALUATION_INVALID')
  }

  const requiredByItem = new Map<string, { required: number; purchasePrice: number; currentStock: number }>()
  for (const ingredient of ingredients) {
    if (!ingredient.inventoryItemId ||
        !Number.isFinite(ingredient.quantityPerUnit) || ingredient.quantityPerUnit <= 0 ||
        !Number.isFinite(ingredient.purchasePrice) || ingredient.purchasePrice < 0 ||
        !Number.isFinite(ingredient.currentStock) || ingredient.currentStock < 0) {
      throw new Error('PRODUCTION_VALUATION_INVALID')
    }
    const required = productionQuantity * ingredient.quantityPerUnit
    if (!Number.isFinite(required) || required <= 0) throw new Error('PRODUCTION_VALUATION_INVALID')
    const existing = requiredByItem.get(ingredient.inventoryItemId)
    if (existing) {
      if (existing.purchasePrice !== ingredient.purchasePrice || existing.currentStock !== ingredient.currentStock) {
        throw new Error('PRODUCTION_VALUATION_INVALID')
      }
      existing.required += required
    } else {
      requiredByItem.set(ingredient.inventoryItemId, {
        required,
        purchasePrice: ingredient.purchasePrice,
        currentStock: ingredient.currentStock,
      })
    }
  }

  const ingredientChanges: ProductionStockChange[] = []
  let totalProductionCost = 0
  for (const [inventoryItemId, item] of requiredByItem) {
    if (!Number.isFinite(item.required) || item.required > item.currentStock) {
      throw new Error('PRODUCTION_INSUFFICIENT_STOCK')
    }
    const newStock = roundQuantity(item.currentStock - item.required)
    // A movement below the stored quantity precision must not create finished
    // stock without consuming its ingredients.
    if (!Number.isFinite(newStock) || newStock < 0 || newStock >= item.currentStock) {
      throw new Error('PRODUCTION_VALUATION_INVALID')
    }
    const previousRawValue = item.currentStock * item.purchasePrice
    const remainingRawValue = newStock * item.purchasePrice
    if (!Number.isFinite(previousRawValue) || !Number.isFinite(remainingRawValue)) {
      throw new Error('PRODUCTION_VALUATION_INVALID')
    }
    // Transfer the change in the rounded stock value. Rounding the consumed
    // quantity independently can create or lose a paise on fractional stock.
    const newValue = roundMoney(remainingRawValue)
    const lineCost = roundMoney(roundMoney(previousRawValue) - newValue)
    totalProductionCost = roundMoney(totalProductionCost + lineCost)
    ingredientChanges.push({
      inventoryItemId,
      requiredQuantity: item.required,
      newStock,
      newValue,
    })
  }

  const finishedStock = roundQuantity(finished.currentStock + productionQuantity)
  if (!Number.isFinite(finishedStock) || finishedStock <= finished.currentStock) {
    throw new Error('PRODUCTION_VALUATION_INVALID')
  }
  const existingFinishedValue = roundMoney(finished.currentStock * finished.purchasePrice)
  const finishedValue = roundMoney(existingFinishedValue + totalProductionCost)
  const finishedPurchasePrice = finishedStock > 0 ? roundUnitCost(finishedValue / finishedStock) : 0
  if (![totalProductionCost, existingFinishedValue, finishedValue, finishedPurchasePrice].every(Number.isFinite)) {
    throw new Error('PRODUCTION_VALUATION_INVALID')
  }

  return {
    ingredientChanges,
    finishedStock,
    finishedValue,
    finishedPurchasePrice,
    totalProductionCost,
  }
}
