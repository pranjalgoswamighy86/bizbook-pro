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
