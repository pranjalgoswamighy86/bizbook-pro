import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const updateStart = source.indexOf("if (action === 'update')")
const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
const updateBlock = source.slice(updateStart, deleteStart)
const deleteBlock = source.slice(deleteStart)

test('purchase update reverses and reapplies Party balances with atomic tenant-scoped writes', () => {
  assert.match(updateBlock, /const oldParties = await tx\.party\.findMany/)
  assert.match(updateBlock, /oldParties\.length !== 1/)
  assert.match(updateBlock, /where: \{[\s\S]*?id: oldParty\.id,[\s\S]*?tenantId: access\.tenantId,[\s\S]*?isDeleted: false/)
  assert.match(updateBlock, /data: \{ currentBalance: \{ decrement: oldDue \} \}/)
  assert.match(updateBlock, /data: \{ currentBalance: \{ increment: newDue \} \}/)
  assert.match(updateBlock, /PURCHASES_LEDGER_CONFLICT/)
  assert.match(updateBlock, /tenantId: access\.tenantId, isDeleted: false/)
})

test('purchase update does not swallow payable ledger failures', () => {
  assert.doesNotMatch(updateBlock, /catch \(payableError\)/)
  assert.match(updateBlock, /Reconcile both the creditor sub-ledger and Party ledger atomically/)
})

test('purchase delete reverses Party and Creditor balances with tenant-scoped atomic decrements', () => {
  assert.ok(deleteBlock.includes('tx.creditor.updateMany('))
  assert.ok(deleteBlock.includes('tx.party.updateMany('))
  assert.ok(deleteBlock.includes('tenantId: access.tenantId, isDeleted: false'))
  assert.ok(deleteBlock.includes('currentBalance: { decrement: due }'))
  assert.ok(deleteBlock.includes('creditorUpdate.count !== 1'))
  assert.ok(deleteBlock.includes('partyUpdate.count !== 1'))
  assert.ok(deleteBlock.includes('PURCHASE_DELETE_LEDGER_CONFLICT'))
})
