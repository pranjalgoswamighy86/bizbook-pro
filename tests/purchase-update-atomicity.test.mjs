import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const updateStart = source.indexOf("if (action === 'update')")
const updateEnd = source.indexOf("if (action === 'delete')", updateStart)
const updateBlock = source.slice(updateStart, updateEnd)

test('purchase update commits purchase, stock, payable, GL and audit side effects atomically', () => {
  assert.ok(updateBlock.includes("db.$transaction(async (tx) =>"))
  assert.ok(updateBlock.includes("isolationLevel: 'Serializable'"))
  for (const model of ['purchase', 'inventoryItem', 'creditor', 'auditLog']) {
    assert.ok(updateBlock.includes('tx.' + model + '.'), 'missing tx.' + model + ' operation')
    if (model === 'purchase') assert.ok(!updateBlock.includes('db.purchase.update'), 'unexpected non-transactional purchase update')
    else assert.ok(!updateBlock.includes('db.' + model + '.'), 'unexpected non-transactional db.' + model + ' operation')
  }
  const sharedPosting = readFileSync('src/lib/gl-posting.ts', 'utf8')
  assert.ok(sharedPosting.includes("tx.tenant.findUnique({ where: { id: tenantId } })"))
  assert.ok(updateBlock.includes("entityType: 'Purchase'"))
  assert.ok(updateBlock.includes('postPurchaseJE(tx, access.tenantId, access.userId'))
})

test('purchase update failures propagate and external backup runs after commit', () => {
  assert.ok(updateBlock.includes('recordWarning = (step: string, err: unknown): never'))
  assert.ok(updateBlock.includes('throw new Error(`[PURCHASE-INTEGRITY]'))
  assert.ok(!updateBlock.includes('warnings.push'))
  const transactionEnd = updateBlock.indexOf("isolationLevel: 'Serializable'")
  const backup = updateBlock.indexOf("triggerAutoBackup(access.tenantId, 'purchase:update')")
  assert.ok(transactionEnd >= 0 && backup > transactionEnd)
})

test('purchase update pre-read is tenant-scoped and excludes soft-deleted rows', () => {
  assert.ok(updateBlock.includes('db.purchase.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })'))
  assert.ok(updateBlock.includes('tx.purchase.update({ where: { id, tenantId: access.tenantId, isDeleted: false }, data })'))
})
