import test from 'node:test'
import assert from 'node:assert/strict'
import { planBatchAllocation, allocateBatchStock, reverseBatchAllocations } from '../.test-build/batch-allocation.js'

const d = (s) => new Date(s)
const now = d('2026-06-01T00:00:00Z')
const batches = [
  { id: 'late', quantity: 10, expiryDate: d('2026-12-01'), createdAt: d('2026-01-01') },
  { id: 'soon', quantity: 5, expiryDate: d('2026-07-01'), createdAt: d('2026-02-01') },
  { id: 'none-old', quantity: 4, expiryDate: null, createdAt: d('2026-01-05') },
  { id: 'none-new', quantity: 4, expiryDate: null, createdAt: d('2026-03-05') },
  { id: 'expired', quantity: 100, expiryDate: d('2026-05-01'), createdAt: d('2025-01-01') },
  { id: 'empty', quantity: 0, expiryDate: d('2026-06-15'), createdAt: d('2026-01-01') },
]

test('FEFO order: earliest expiry first, no-expiry last (FIFO), expired and empty batches skipped', () => {
  const plan = planBatchAllocation(batches, 17, now)
  assert.deepEqual(plan, [
    { batchId: 'soon', quantity: 5 },
    { batchId: 'late', quantity: 10 },
    { batchId: 'none-old', quantity: 2 },
  ])
})

test('insufficient stock throws and never returns a partial plan', () => {
  assert.throws(() => planBatchAllocation(batches, 24, now), /BATCH_INSUFFICIENT_STOCK/)
  assert.throws(() => planBatchAllocation(batches, 0, now), /BATCH_INVALID_QUANTITY/)
})

function fakeTx(initial) {
  const state = { batches: structuredClone(initial).map((b) => ({ tenantId: 't1', inventoryItemId: 'i1', isActive: true, ...b })), allocations: [] }
  let n = 0
  const tx = {
    batch: {
      findMany: async ({ where }) => state.batches.filter((b) => b.tenantId === where.tenantId && b.inventoryItemId === where.inventoryItemId && b.isActive),
      updateMany: async ({ where, data }) => {
        const b = state.batches.find((x) => x.id === where.id && x.tenantId === where.tenantId && (!where.quantity || x.quantity >= where.quantity.gte))
        if (!b) return { count: 0 }
        if (data.quantity.decrement) b.quantity -= data.quantity.decrement
        if (data.quantity.increment) b.quantity += data.quantity.increment
        return { count: 1 }
      },
    },
    batchAllocation: {
      count: async ({ where }) => state.allocations.filter((a) => a.tenantId === where.tenantId && a.sourceType === where.sourceType && a.sourceId === where.sourceId && a.inventoryItemId === where.inventoryItemId && a.reversedAt === null).length,
      create: async ({ data }) => { state.allocations.push({ id: `a${++n}`, reversedAt: null, createdAt: new Date(n), ...data }); },
      findMany: async ({ where }) => state.allocations.filter((a) => a.tenantId === where.tenantId && a.sourceType === where.sourceType && a.sourceId === where.sourceId && a.reversedAt === null),
      updateMany: async ({ where, data }) => {
        const a = state.allocations.find((x) => x.id === where.id && x.reversedAt === null)
        if (!a) return { count: 0 }
        a.reversedAt = data.reversedAt
        return { count: 1 }
      },
    },
  }
  return { tx, state }
}

test('allocation decrements batches and records durable rows; reversal restores exactly once', async () => {
  const { tx, state } = fakeTx(batches.map(({ id, quantity, expiryDate, createdAt }) => ({ id, quantity, expiryDate, createdAt })))
  const plan = await allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 12, sourceType: 'SALE', sourceId: 's1', now })
  assert.equal(plan.length, 2)
  assert.equal(state.batches.find((b) => b.id === 'soon').quantity, 0)
  assert.equal(state.batches.find((b) => b.id === 'late').quantity, 3)
  assert.equal(state.allocations.length, 2)

  const first = await reverseBatchAllocations(tx, { tenantId: 't1', sourceType: 'SALE', sourceId: 's1' })
  assert.equal(first.restored, 12)
  assert.equal(state.batches.find((b) => b.id === 'soon').quantity, 5)
  assert.equal(state.batches.find((b) => b.id === 'late').quantity, 10)
  const second = await reverseBatchAllocations(tx, { tenantId: 't1', sourceType: 'SALE', sourceId: 's1' })
  assert.equal(second.restored, 0, 'a repeated reversal must not restore stock twice')
})

test('allocation obtains a transaction-scoped lock before checking idempotency', async () => {
  const { tx } = fakeTx([{ id: 'a', quantity: 5, expiryDate: null, createdAt: d('2026-01-01') }])
  let lockSql = ''
  let lockKey = ''
  tx.$queryRaw = async (strings, key) => {
    lockSql = strings.join('$1')
    lockKey = key
    return [{ locked: 1 }]
  }
  await allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 1, sourceType: 'SALE', sourceId: 's-lock', now })
  assert.match(lockSql, /pg_advisory_xact_lock\(hashtextextended/)
  assert.equal(lockKey, 'batch-allocation:t1:SALE:s-lock:i1')
})

test('a second allocation for the same document is rejected', async () => {
  const { tx } = fakeTx(batches.map(({ id, quantity, expiryDate, createdAt }) => ({ id, quantity, expiryDate, createdAt })))
  await allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 1, sourceType: 'SALE', sourceId: 's1', now })
  await assert.rejects(allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 1, sourceType: 'SALE', sourceId: 's1', now }), /BATCH_ALREADY_ALLOCATED/)
})

test('a lost race on a batch aborts the unit of work (caller transaction rolls back)', async () => {
  const { tx } = fakeTx([{ id: 'a', quantity: 5, expiryDate: null, createdAt: d('2026-01-01') }])
  const realUpdate = tx.batch.updateMany
  tx.batch.updateMany = async () => ({ count: 0 })
  await assert.rejects(allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 2, sourceType: 'SALE', sourceId: 's9', now }), /BATCH_INSUFFICIENT_STOCK/)
  tx.batch.updateMany = realUpdate
})

test('other tenants cannot see or reverse allocations', async () => {
  const { tx, state } = fakeTx([{ id: 'a', quantity: 5, expiryDate: null, createdAt: d('2026-01-01') }])
  await allocateBatchStock(tx, { tenantId: 't1', inventoryItemId: 'i1', quantity: 2, sourceType: 'SALE', sourceId: 's1', now })
  const r = await reverseBatchAllocations(tx, { tenantId: 't2', sourceType: 'SALE', sourceId: 's1' })
  assert.equal(r.restored, 0)
  assert.equal(state.batches[0].quantity, 3)
})

test('fractional batch quantities are allocated without rounding up or down', () => {
  const lots = [{ id: 'tiny', quantity: 0.0006, expiryDate: null, createdAt: now }]
  assert.deepEqual(planBatchAllocation(lots, 0.0004, now), [{ batchId: 'tiny', quantity: 0.0004 }])
  assert.deepEqual(planBatchAllocation(lots, 0.0006, now), [{ batchId: 'tiny', quantity: 0.0006 }])
  assert.throws(() => planBatchAllocation(lots, 0.0007, now), /BATCH_INSUFFICIENT_STOCK/)
})

test('floating-point residue does not reject sufficient batch stock', () => {
  const lots = [0.1, 0.2].map((quantity, index) => ({
    id: String(index), quantity, expiryDate: null, createdAt: now,
  }))
  const plan = planBatchAllocation(lots, 0.1 + 0.2, now)
  assert.ok(Math.abs(plan.reduce((sum, line) => sum + line.quantity, 0) - (0.1 + 0.2)) < 1e-15)
  assert.ok(plan.every((line) => line.quantity <= lots.find((lot) => lot.id === line.batchId).quantity))
})
