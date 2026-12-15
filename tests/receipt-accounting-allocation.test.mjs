import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/receipts/route.ts', 'utf8')
const accounting = readFileSync('src/lib/receipt-accounting.ts', 'utf8')
const ui = readFileSync('src/components/modules/receipts.tsx', 'utf8')

test('unlinked receipts post to Customer Advances, not Accounts Receivable', () => {
  assert.match(accounting, /await ensureAccount\(tx, tenantId, '20150', 'Advances from Customers', 'Liability'\)/)
  assert.match(accounting, /Unallocated customer advance/)
  assert.match(accounting, /Customer advance liability/)
})

test('invoice-linked receipts require a tenant-owned confirmed invoice and matching party', () => {
  assert.match(accounting, /where: \{ invoiceNumber: ref, tenantId, isDeleted: false \}/)
  assert.match(accounting, /RECEIPT_INVOICE_NOT_FOUND/)
  assert.match(accounting, /RECEIPT_INVOICE_PARTY_MISMATCH/)
  assert.match(accounting, /RECEIPT_INVOICE_NOT_CONFIRMED/)
  assert.match(accounting, /RECEIPT_EXCEEDS_OUTSTANDING/)
})

test('invoice balance updates use optimistic version checks and serializable transactions', () => {
  assert.match(accounting, /where: \{ id: sale.id, tenantId, isDeleted: false, version: sale.version \}/)
  assert.match(accounting, /version: \{ increment: 1 \}/)
  assert.equal((route.match(/runReceiptSerializableTransaction\(/g) || []).length, 3)
  assert.match(accounting, /client\.\$transaction\(work, \{ isolationLevel: 'Serializable' \}\)/)
  assert.match(accounting, /RECEIPT_ALLOCATION_CONFLICT/)
})

test('unlinked advances do not change invoice or debtor sub-ledgers', () => {
  assert.match(accounting, /if \(!ref\) return/)
  assert.match(accounting, /if \(String\(receipt.invoiceRef \|\| ''\)\.trim\(\)\)/)
  assert.match(accounting, /Customer Advances/)
})

test('historical unlinked receipts already credited to AR are protected from silent reclassification', () => {
  assert.match(route, /guardLegacyUnlinkedReceiptEdit/)
  assert.match(accounting, /export async function guardLegacyUnlinkedReceiptEdit/)
  assert.match(accounting, /if \(String\(receipt\.invoiceRef \|\| ''\)\.trim\(\)\) return/)
  assert.match(accounting, /line\.account\?\.accountCode === '10300'/)
  assert.match(accounting, /RECEIPT_LEGACY_UNLINKED_REQUIRES_RECONCILIATION/)
})

test('receipt UI exposes invoice reference and explains unlinked advances', () => {
  assert.match(ui, /Invoice Reference \(optional\)/)
  assert.match(ui, /record this receipt as a customer advance/)
  assert.match(ui, /Receipt not saved/)
})

test('receipt edit and delete requests include tenant scope required by API authorization', () => {
  assert.match(ui, /action: 'update', id: editingId, tenantId: tenant\.id/)
  assert.match(ui, /action: 'delete', id, tenantId: tenant\?\.id/)
})

test('receipt allocations resolve case-insensitive customer ledgers and reject duplicates', () => {
  assert.match(accounting, /canonicalPartyName = String\(sale\.partyName \|\| ''\)\.trim\(\)/)
  assert.match(accounting, /name: \{ equals: canonicalPartyName, mode: 'insensitive' \}/)
  assert.match(accounting, /debtors\.length > 1/)
  assert.match(accounting, /parties\.length > 1/)
  assert.match(accounting, /RECEIPT_PARTY_LEDGER_AMBIGUOUS/)
})

test('receipt updates normalize changed party and invoice references', () => {
  assert.match(route, /if \(data\.partyName !== undefined\) data\.partyName = String\(data\.partyName\)\.trim\(\)/)
  assert.match(route, /if \(data\.invoiceRef !== undefined\) data\.invoiceRef = String\(data\.invoiceRef \|\| ''\)\.trim\(\) \|\| null/)
})

test('invoice-linked receipts reject duplicate active invoice references instead of selecting an arbitrary sale', () => {
  assert.equal((accounting.match(/const matchingSales = await tx\.sale\.findMany\(/g) || []).length, 2)
  assert.match(accounting, /matchingSales\.length > 1\) throw new Error\('RECEIPT_INVOICE_AMBIGUOUS'\)/)
  assert.match(route, /code: 'RECEIPT_INVOICE_AMBIGUOUS'/)
})

test('party ledger write rechecks tenant ownership and active-record state', () => {
  assert.ok(accounting.includes('const partyUpdate = await tx.party.updateMany({'))
  assert.ok(accounting.includes('where: { id: party.id, tenantId, isDeleted: false }'))
  assert.ok(accounting.includes("if (partyUpdate.count !== 1) throw new Error('RECEIPT_ALLOCATION_CONFLICT')"))
})

test('receipt create and update round amounts to two decimal places before allocation', () => {
  assert.match(route, /data\.amount = roundTo2\(Number\(data\.amount\)\)/)
  assert.match(accounting, /const normalizedAmount = roundTo2\(Number\(amount\)\)/)
  assert.match(accounting, /RECEIPT_AMOUNT_INVALID/)
  assert.match(accounting, /if \(normalizedAmount > outstanding\)/)
  assert.doesNotMatch(accounting, /outstanding \+ 0\.009/)
})


test('debtor receipt allocation rechecks tenant ownership, active state, and version', () => {
  assert.ok(accounting.includes('where: { id: debtor.id, tenantId, isDeleted: false, version: debtor.version }'))
  assert.ok(accounting.includes("if (debtorUpdate.count !== 1) throw new Error('RECEIPT_ALLOCATION_CONFLICT')"))
})
