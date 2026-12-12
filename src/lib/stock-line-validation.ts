export interface InvalidStockTrackedLine {
  row: number
  reason: 'missing-name' | 'invalid-quantity'
}

/**
 * Goods must carry a description and a positive finite quantity before a
 * sale/purchase can be persisted. Service lines do not consume physical stock.
 * Empty, zero, NaN and infinite quantities must never silently bypass stock
 * movement while the financial document is still posted.
 */
export function findInvalidStockTrackedLines(items: unknown): InvalidStockTrackedLine[] {
  if (!Array.isArray(items)) return []

  const invalid: InvalidStockTrackedLine[] = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue

    const line = item as Record<string, unknown>
    const kind = String(line.saleItemType ?? line.itemType ?? '').trim().toUpperCase()
    if (kind === 'SERVICE') continue

    const name = String(line.name ?? '').trim()
    if (!name) {
      invalid.push({ row: index + 1, reason: 'missing-name' })
      continue
    }

    const rawQuantity = line.qty
    const quantity = rawQuantity === null || rawQuantity === undefined || rawQuantity === ''
      ? Number.NaN
      : Number(rawQuantity)
    if (!Number.isFinite(quantity) || quantity <= 0) {
      invalid.push({ row: index + 1, reason: 'invalid-quantity' })
    }
  }
  return invalid
}
