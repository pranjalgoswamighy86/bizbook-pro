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
  assert.match(update, /tx\\.creditor\\.findMany\\(\\{\\s*where:\\s*\\{\\s*name:\\s*purchase\\.partyName,[\\s\\S]*?tenantId:\\s*access\\.tenantId,[\\s\\S]*?isDeleted:\\s*false[\\s\\S]*?\\},\\s*take:\\s*2/)
  assert.match(update, /newCreditors\\.length > 1/)
  assert.match(update, /version:\\s*creditor\\.version,[\\s\\S]*?currentBalance:\\s*\\{ equals: creditor\\.currentBalance \\}/)
  assert.match(update, /tx\\.party\\.findMany\\(\\{[\\s\\S]*?name:\\s*purchase\\.partyName,[\\s\\S]*?tenantId:\\s*access\\.tenantId,[\\s\\S]*?isDeleted:\\s*false/)
  assert.match(update, /!\\['BOTH', 'SUPPLIER'\\]\\.includes\\(party\\.type\\)/)
  assert.match(update, /PURCHASES_SUPPLIER_PARTY_TYPE_CONFLICT/)
  assert.match(update, /isDeleted:\\s*true/)
  assert.match(update, /PURCHASES_SUPPLIER_PARTY_ARCHIVED/)
  assert.match(source, /code:\\s*'PURCHASES_LEDGER_CONFLICT',[\\s\\S]*?status:\\s*409/)
})
