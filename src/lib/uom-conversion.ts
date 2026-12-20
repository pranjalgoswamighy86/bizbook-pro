// Unit-of-measure conversion with explicit, per-item factors. A conversion is
// only applied when a factor is declared; unknown pairs are rejected rather
// than guessed.

export type UomFactor = { fromUnit: string; toUnit: string; factor: number }

const norm = (u: string) => String(u || '').trim().toUpperCase()

/** Convert `quantity` of `fromUnit` into the stock (base) unit. Rounded to 3 decimals. */
export function convertToBaseUnit(quantity: number, fromUnit: string, baseUnit: string, factors: UomFactor[]): number {
  if (!Number.isFinite(quantity) || quantity < 0) throw new Error('UOM_INVALID_QUANTITY')
  const from = norm(fromUnit)
  const base = norm(baseUnit)
  if (!from || !base) throw new Error('UOM_UNIT_REQUIRED')
  if (from === base) return Math.round(quantity * 1000) / 1000
  const direct = factors.find((f) => norm(f.fromUnit) === from && norm(f.toUnit) === base)
  const inverse = factors.find((f) => norm(f.fromUnit) === base && norm(f.toUnit) === from)
  let factor: number | null = null
  if (direct) factor = direct.factor
  else if (inverse && inverse.factor > 0) factor = 1 / inverse.factor
  if (factor === null || !Number.isFinite(factor) || factor <= 0) throw new Error('UOM_CONVERSION_UNDEFINED')
  return Math.round(quantity * factor * 1000) / 1000
}
