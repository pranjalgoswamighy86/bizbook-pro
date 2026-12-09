import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const updateStart = source.indexOf("if (action === 'update')")
const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
const updateBlock = source.slice(updateStart, deleteStart)
const deleteBlock = source.slice(deleteStart)

test('purchase update reverses the old Party balance and applies the new Party balance', () => {
  assert.match(updateBlock, /oldParty\\.currentBalance - oldDue/)
  assert.match(updateBlock, /party\\.currentBalance \\+ newDue/)
  assert.match(updateBlock, /tenantId: access\\.tenantId, isDeleted: false/)
})

test('purchase update does not swallow payable ledger failures', () => {
  assert.doesNotMatch(updateBlock, /catch \\(payableError\\)/)
  assert.match(updateBlock, /Reconcile both the creditor sub-ledger and Party ledger atomically/)
})

test('purchase delete reverses Party and Creditor balances with tenant-scoped atomic decrements', () => {
  assert.match(deleteBlock, /tx\\.creditor\\.updateMany\\([\\s\\S]*?tenantId: access\\.tenantId, isDeleted: false[\\s\\S]*?currentBalance: \\{ decrement: due \\}/)
  assert.match(deleteBlock, /tx\\.party\\.updateMany\\([\\s\\S]*?tenantId: access\\.tenantId, isDeleted: false[\\s\\S]*?currentBalance: \\{ decrement: due \\}/)
  assert.match(deleteBlock, /creditorUpdate\\.count !== 1/)
  assert.match(deleteBlock, /partyUpdate\\.count !== 1/)
  assert.match(deleteBlock, /PURCHASE_DELETE_LEDGER_CONFLICT/)
})
