// Batch stock allocation (earliest-expiry-first, then oldest-first) with durable,
// idempotent reversal. Every function that writes must run inside one database
// transaction so a failure after a partial decrement rolls the whole unit back.

export type AllocatableBatch = {
  id: string
  quantity: number
  expiryDate: Date | null
  createdAt: Date
  isActive?: boolean
}

export type AllocationPlanLine = { batchId: string; quantity: number }

/**
 * Plan a FEFO allocation: batches expiring soonest first, batches without an
 * expiry last (FIFO by creation among equals). Expired batches are never used.
 * Throws BATCH_INSUFFICIENT_STOCK without returning a partial plan.
 */
export function planBatchAllocation(batches: AllocatableBatch[], requested: number, now: Date = new Date()): AllocationPlanLine[] {
  if (!Number.isFinite(requested) || requested <= 0) throw new Error('BATCH_INVALID_QUANTITY')
  const usable = batches
    .filter((b) => b.isActive !== false && Number.isFinite(b.quantity) && b.quantity > 0 && (!b.expiryDate || b.expiryDate.getTime() > now.getTime()))
    .sort((a, b) => {
      const ea = a.expiryDate ? a.expiryDate.getTime() : Number.POSITIVE_INFINITY
      const eb = b.expiryDate ? b.expiryDate.getTime() : Number.POSITIVE_INFINITY
      if (ea !== eb) return ea < eb ? -1 : 1
      const c = a.createdAt.getTime() - b.createdAt.getTime()
      return c !== 0 ? c : a.id.localeCompare(b.id)
    })
  // Allow only floating-point residue relative to the requested quantity.
  const tolerance = Number.EPSILON * requested * 4
  let remaining = requested
  const plan: AllocationPlanLine[] = []
  for (const b of usable) {
    if (remaining <= tolerance) break
    const take = Math.min(b.quantity, remaining)
    plan.push({ batchId: b.id, quantity: take })
    remaining = Math.max(0, remaining - take)
  }
  if (remaining > tolerance) throw new Error('BATCH_INSUFFICIENT_STOCK')
  return plan
}

type Tx = any

/**
 * Allocate and durably record batch stock for a source document.
 * Each decrement is a guarded updateMany (quantity >= take) so concurrent
 * allocations cannot drive a batch negative; any failed guard throws and the
 * enclosing transaction rolls everything back.
 */
export async function allocateBatchStock(
  tx: Tx,
  args: { tenantId: string; inventoryItemId: string; quantity: number; sourceType: string; sourceId: string; now?: Date },
) {
  // Serialize allocations for the same tenant/document/item. The row-level
  // quantity guard below protects individual lots; this lock also prevents two
  // concurrent transactions from both passing the idempotency check.
  if (typeof tx.$queryRaw === 'function') {
    const lockKey = `batch-allocation:${args.tenantId}:${args.sourceType}:${args.sourceId}:${args.inventoryItemId}`
    await tx.$queryRaw`WITH lock_guard AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) SELECT 1::int AS locked FROM lock_guard`
  } else if (typeof tx.batchAllocation?.count !== 'function') {
    throw new Error('BATCH_TRANSACTION_REQUIRED')
  }
  const existing = await tx.batchAllocation.count({
    where: { tenantId: args.tenantId, sourceType: args.sourceType, sourceId: args.sourceId, inventoryItemId: args.inventoryItemId, reversedAt: null },
  })
  if (existing > 0) throw new Error('BATCH_ALREADY_ALLOCATED')
  const batches = await tx.batch.findMany({
    where: { tenantId: args.tenantId, inventoryItemId: args.inventoryItemId, isActive: true },
    select: { id: true, quantity: true, expiryDate: true, createdAt: true, isActive: true },
  })
  const plan = planBatchAllocation(batches, args.quantity, args.now)
  for (const line of plan) {
    const res = await tx.batch.updateMany({
      where: { id: line.batchId, tenantId: args.tenantId, isActive: true, quantity: { gte: line.quantity } },
      data: { quantity: { decrement: line.quantity } },
    })
    if (res.count !== 1) throw new Error('BATCH_INSUFFICIENT_STOCK')
    await tx.batchAllocation.create({
      data: {
        tenantId: args.tenantId,
        batchId: line.batchId,
        inventoryItemId: args.inventoryItemId,
        sourceType: args.sourceType,
        sourceId: args.sourceId,
        quantity: line.quantity,
      },
    })
  }
  return plan
}

/**
 * Restore the exact quantities taken from each batch (edit, cancel, return).
 * Each allocation row is claimed (reversedAt set) before its quantity is
 * restored, so a repeated or concurrent reversal restores nothing twice.
 * This implementation performs a full reversal only. Partial-return allocation
 * accounting is not implemented; callers must not use it for partial returns.
 */
export async function reverseBatchAllocations(
  tx: Tx,
  args: { tenantId: string; sourceType: string; sourceId: string; inventoryItemId?: string; now?: Date },
) {
  const rows = await tx.batchAllocation.findMany({
    where: {
      tenantId: args.tenantId,
      sourceType: args.sourceType,
      sourceId: args.sourceId,
      reversedAt: null,
      ...(args.inventoryItemId ? { inventoryItemId: args.inventoryItemId } : {}),
    },
    orderBy: { createdAt: 'asc' },
  })
  let restored = 0
  for (const row of rows) {
    const claim = await tx.batchAllocation.updateMany({
      where: { id: row.id, tenantId: args.tenantId, reversedAt: null },
      data: { reversedAt: args.now ?? new Date() },
    })
    if (claim.count !== 1) continue
    const res = await tx.batch.updateMany({
      where: { id: row.batchId, tenantId: args.tenantId },
      data: { quantity: { increment: row.quantity } },
    })
    if (res.count !== 1) throw new Error('BATCH_REVERSAL_TARGET_MISSING')
    restored += row.quantity
  }
  return { restored, allocations: rows.length }
}
