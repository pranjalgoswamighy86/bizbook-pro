import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('purchase edit requires exactly one active tenant-scoped supplier creditor and party before reversing old payable', () => {
  const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'update')")
  const end = source.indexOf("if (action === 'delete')", start)
  const update = source.slice(start, end)
  assert.match(update, /tx\.creditor\.findMany\(\{\s*where:\s*\{\s*name:\s*oldPurchase\.partyName,\s*tenantId:\s*access\.tenantId,\s*isDeleted:\s*false\s*\},\s*take:\s*2/)
  assert.match(update, /oldCreditors\.length !== 1/)
  assert.match(update, /PURCHASES_LEDGER_MISSING/)
  assert.match(update, /PURCHASES_LEDGER_AMBIGUOUS/)
  assert.match(update, /tx\.party\.findMany\(\{\s*where:\s*\{[\s\S]*?name: oldPurchase\.partyName,[\s\S]*?tenantId: access\.tenantId,[\s\S]*?isDeleted: false,[\s\S]*?type: \{ in: \['BOTH', 'SUPPLIER'\] \},[\s\S]*?\},[\s\S]*?take: 2/)
  assert.match(update, /oldParties\.length !== 1/)
})

test('purchase edit reverses old payables only with compare-and-swap and sufficient balances', () => {
  const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'update')")
  const end = source.indexOf("if (action === 'delete')", start)
  const update = source.slice(start, end)
  assert.match(update, /version: oldCreditor\.version,[\s\S]*?currentBalance: \{ equals: oldCreditor\.currentBalance, gte: oldDue \}/)
  assert.match(update, /currentBalance: \{ decrement: oldDue \}, version: \{ increment: 1 \}/)
  assert.match(update, /currentBalance: \{ equals: oldParty\.currentBalance, gte: oldDue \}/)
  assert.match(update, /currentBalance: \{ decrement: oldDue \}/)
  assert.match(update, /creditor balance is insufficient or changed during purchase edit/)
  assert.match(update, /party balance is insufficient or changed during purchase edit/)
})

test('purchase edit validates the new supplier ledgers and returns reconciliation conflicts', () => {
  const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
  const start = source.indexOf("if (action === 'update')")
  const end = source.indexOf("if (action === 'delete')", start)
  const update = source.slice(start, end)
  assert.ok(update.includes('tx.creditor.findMany({'))
  assert.ok(update.includes('newCreditors.length > 1'))
  assert.ok(update.includes('version: creditor.version'))
  assert.ok(update.includes('currentBalance: { equals: creditor.currentBalance }'))
  assert.ok(update.includes('tx.party.findMany({'))
  assert.ok(update.includes("!['BOTH', 'SUPPLIER'].includes(party.type)"))
  assert.ok(update.includes('PURCHASES_SUPPLIER_PARTY_TYPE_CONFLICT'))
  assert.ok(update.includes('isDeleted: true'))
  assert.ok(update.includes('PURCHASES_SUPPLIER_PARTY_ARCHIVED'))
  assert.ok(source.includes("code: 'PURCHASES_LEDGER_CONFLICT'"))
  assert.ok(source.includes('}, { status: 409 })'))
})
