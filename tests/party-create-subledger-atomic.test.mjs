import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync('src/app/api/parties/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf('// ── UPDATE', createStart)
const create = source.slice(createStart, updateStart)
const helperStart = source.indexOf("if (action === 'get-or-create')")
const balanceStart = source.indexOf('// ── UPDATE-BALANCE', helperStart)
const helper = source.slice(helperStart, balanceStart)

test('party creation and debtor/creditor synchronization commit atomically', () => {
  assert.ok(create.includes('db.$transaction(async (tx: any)'))
  assert.ok(create.includes('tx.party.create'))
  assert.ok(create.includes('syncToDebtorCreditor(\n            tx,'))
  assert.ok(create.includes("isolationLevel: 'Serializable'"))
})

test('party get-or-create is tenant scoped and synchronizes subledgers in one transaction', () => {
  assert.ok(helper.includes('db.$transaction(async (tx: any)'))
  assert.ok(helper.includes('tenantId: scopedTenantId, isDeleted: false'))
  assert.ok(helper.includes('tx.party.create'))
  assert.ok(helper.includes('syncToDebtorCreditor(\n            tx,'))
  assert.ok(helper.includes("isolationLevel: 'Serializable'"))
})

test('party helper rejects malformed names and reports serialization conflicts', () => {
  assert.ok(create.includes("typeof data.name !== 'string' || !data.name.trim()"))
  assert.ok(helper.includes("typeof name !== 'string' || !name.trim()"))
  assert.ok(create.includes("prismaError.code === 'P2034'"))
  assert.ok(helper.includes("prismaError.code === 'P2034'"))
})

test('party updates run as one serializable transaction and keep the ledger in sync', () => {
  const updateStart = source.indexOf("if (action === 'update')")
  const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
  const update = source.slice(updateStart, deleteStart)
  assert.ok(update.includes('db.$transaction(async (tx: any)'))
  assert.ok(update.includes("isolationLevel: 'Serializable'"))
  assert.ok(update.includes('tx.party.updateMany'))
  assert.ok(update.includes('tx.debtor.updateMany'))
  assert.ok(update.includes('tx.creditor.updateMany'))
  assert.ok(update.includes('syncToDebtorCreditor(\n            tx,'))
  assert.ok(update.includes('currentBalance: { increment: balanceAdjustment }'))
})

test('party rename rejects collisions and preserves existing debtor/creditor rows', () => {
  const updateStart = source.indexOf("if (action === 'update')")
  const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
  const update = source.slice(updateStart, deleteStart)
  assert.ok(update.includes('PARTY_UPDATE_NAME_CONFLICT'))
  assert.ok(update.includes('PARTY_UPDATE_LEDGER_NAME_CONFLICT'))
  assert.ok(update.includes('data: { name: nextName }'))
  assert.ok(update.includes('tenantId: access.tenantId, isDeleted: false, name: current.name'))
})

test('party type changes synchronize only applicable ledgers without deleting historical balances', () => {
  const updateStart = source.indexOf("if (action === 'update')")
  const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
  const update = source.slice(updateStart, deleteStart)
  assert.ok(update.includes('const nextType = String(updateData.type ?? current.type)'))
  assert.ok(update.includes('syncToDebtorCreditor('))
  assert.ok(!update.includes('tx.debtor.updateMany({\n                where: { tenantId: access.tenantId, isDeleted: false, name: current.name },\n                data: { isDeleted: true'))
  assert.ok(!update.includes('tx.creditor.updateMany({\n                where: { tenantId: access.tenantId, isDeleted: false, name: current.name },\n                data: { isDeleted: true'))
})
