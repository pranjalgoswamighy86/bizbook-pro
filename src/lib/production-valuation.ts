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

const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100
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
  if (!Number.isFinite(productionQuantity) || productionQuantity <= 0) {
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
    const lineCost = roundMoney(item.required * item.purchasePrice)
    totalProductionCost = roundMoney(totalProductionCost + lineCost)
    ingredientChanges.push({
      inventoryItemId,
      requiredQuantity: item.required,
      newStock,
      newValue: roundMoney(newStock * item.purchasePrice),
    })
  }

  const finishedStock = roundQuantity(finished.currentStock + productionQuantity)
  const existingFinishedValue = roundMoney(finished.currentStock * finished.purchasePrice)
  const finishedValue = roundMoney(existingFinishedValue + totalProductionCost)
  const finishedPurchasePrice = finishedStock > 0 ? roundUnitCost(finishedValue / finishedStock) : 0

  return {
    ingredientChanges,
    finishedStock,
    finishedValue,
    finishedPurchasePrice,
    totalProductionCost,
  }
}
