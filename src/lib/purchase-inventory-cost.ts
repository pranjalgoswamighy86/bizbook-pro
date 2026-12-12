/**
 * Calculate the net unit cost of a purchase line after its line-level discount.
 * GST is intentionally excluded because recoverable input tax is not inventory cost.
 */
export function getPurchaseLineUnitCost(quantity: number, unitRate: number, discount = 0): number {
  if (!Number.isFinite(quantity) || quantity <= 0 ||
      !Number.isFinite(unitRate) || unitRate < 0 ||
      !Number.isFinite(discount) || discount < 0) {
    throw new Error('PURCHASE_INVALID_LINE_COST: Quantity, rate and discount must be finite non-negative values.')
  }

  const grossAmount = quantity * unitRate
  if (!Number.isFinite(grossAmount) || discount > grossAmount + 0.01) {
    throw new Error('PURCHASE_INVALID_LINE_DISCOUNT: Line discount cannot exceed the line amount.')
  }

  return Math.max(0, (grossAmount - discount) / quantity)
}
