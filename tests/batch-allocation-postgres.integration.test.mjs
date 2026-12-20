import test from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { allocateBatchStock, reverseBatchAllocations } from '../.test-build/batch-allocation.js'

const url = process.env.BIZBOOK_TEST_DATABASE_URL
const safe = (() => { try { const u = new URL(url); return ['localhost', '127.0.0.1'].includes(u.hostname) && u.pathname === '/bizbook_test' } catch { return false } })()

test('FEFO allocation, rollback on shortage and reversal work in real PostgreSQL', { skip: !safe ? 'Requires isolated localhost bizbook_test PostgreSQL database' : false }, async () => {
  const prisma = new PrismaClient({ datasources: { db: { url } } })
  const sfx = `${Date.now()}`
  try {
    const tenant = await prisma.tenant.create({ data: { name: `Batch e2e ${sfx}` } })
    const item = await prisma.inventoryItem.create({ data: { name: 'Item', unit: 'PCS', tenantId: tenant.id } })
    const mk = (n, qty, exp) => prisma.batch.create({ data: { tenantId: tenant.id, inventoryItemId: item.id, batchNumber: n, quantity: qty, expiryDate: exp } })
    const soon = await mk('SOON', 5, new Date(Date.now() + 30 * 864e5))
    const late = await mk('LATE', 10, new Date(Date.now() + 300 * 864e5))
    const qty = async (id) => (await prisma.batch.findUniqueOrThrow({ where: { id } })).quantity

    await prisma.$transaction((tx) => allocateBatchStock(tx, { tenantId: tenant.id, inventoryItemId: item.id, quantity: 8, sourceType: 'SALE', sourceId: 's1' }))
    assert.equal(await qty(soon.id), 0)
    assert.equal(await qty(late.id), 7)

    await assert.rejects(prisma.$transaction((tx) => allocateBatchStock(tx, { tenantId: tenant.id, inventoryItemId: item.id, quantity: 50, sourceType: 'SALE', sourceId: 's2' })), /BATCH_INSUFFICIENT_STOCK/)
    assert.equal(await qty(late.id), 7, 'failed allocation must leave no partial decrement')
    assert.equal(await prisma.batchAllocation.count({ where: { sourceId: 's2' } }), 0)

    const r = await prisma.$transaction((tx) => reverseBatchAllocations(tx, { tenantId: tenant.id, sourceType: 'SALE', sourceId: 's1' }))
    assert.equal(r.restored, 8)
    assert.equal(await qty(soon.id), 5)
    assert.equal(await qty(late.id), 10)
    const again = await prisma.$transaction((tx) => reverseBatchAllocations(tx, { tenantId: tenant.id, sourceType: 'SALE', sourceId: 's1' }))
    assert.equal(again.restored, 0)
    await prisma.tenant.delete({ where: { id: tenant.id } })
  } finally { await prisma.$disconnect() }
})
