import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/payments/route.ts', 'utf8')
const helperStart = route.indexOf('async function applyPaymentToCreditorAndPurchase')
const helperEnd = route.indexOf('export async function POST', helperStart)
const helper = route.slice(helperStart, helperEnd)
const catchBlock = route.slice(route.lastIndexOf('} catch (error: any)'))

test('payment creditor and party balances use tenant-scoped compare-and-swap writes', () => {
  assert.ok(helper.includes('tx.creditor.updateMany('))
  assert.ok(helper.includes('version: creditor.version'))
  assert.ok(helper.includes('version: { increment: 1 }'))
  assert.ok(helper.includes('tx.party.updateMany('))
  assert.ok(helper.includes('currentBalance: party.currentBalance'))
  assert.ok(helper.includes('tenantId, isDeleted: false'))
  assert.ok(helper.includes('PAYMENT_LEDGER_CONFLICT'))
  assert.doesNotMatch(helper, /tx\.(creditor|party)\.update\(/)
})

test('linked purchase payment totals use version-checked tenant-scoped updates', () => {
  assert.ok(helper.includes('tx.purchase.updateMany('))
  assert.ok(helper.includes('version: purchase.version'))
  assert.ok(helper.includes('version: { increment: 1 }'))
  assert.ok(helper.includes('PAYMENT_PURCHASE_CONFLICT'))
  assert.doesNotMatch(helper, /tx\.purchase\.update\(/)
})

test('payment edits and deletes use optimistic version checks and active tenant scope', () => {
  const updateStart = route.indexOf("if (action === 'update')")
  const deleteStart = route.indexOf("if (action === 'delete')")
  const listStart = route.indexOf("if (action === 'list')")
  const updateBlock = route.slice(updateStart, deleteStart)
  const deleteBlock = route.slice(deleteStart, listStart)
  assert.ok(updateBlock.includes('version: existing.version'))
  assert.ok(updateBlock.includes('version: { increment: 1 }'))
  assert.ok(updateBlock.includes("isolationLevel: 'Serializable'"))
  assert.ok(deleteBlock.includes('version: existing.version'))
  assert.ok(deleteBlock.includes('tenantId: access.tenantId, isDeleted: false'))
  assert.ok(deleteBlock.includes("isolationLevel: 'Serializable'"))
})

test('payment concurrency conflicts are returned as retryable HTTP 409 responses', () => {
  assert.ok(catchBlock.includes('PAYMENT_CONCURRENCY_CONFLICT'))
  assert.ok(catchBlock.includes('status: 409'))
  assert.ok(catchBlock.includes("error?.message === 'PAYMENT_NOT_FOUND'"))
})

test('payment invoice references cannot settle another supplier invoice', () => {
  assert.ok(helper.includes('const invoiceMatches = await tx.purchase.findMany('))
  assert.ok(helper.includes('purchase.partyName.trim().toLowerCase() === normalizedParty'))
  assert.ok(helper.includes('PAYMENT_PURCHASE_PARTY_MISMATCH'))
  assert.ok(helper.includes('PAYMENT_PURCHASE_AMBIGUOUS'))
  assert.ok(route.includes('date, partyName, and amount are required'))
})

test('supplier payments cannot exceed invoice or creditor outstanding balances', () => {
  assert.ok(helper.includes('PAYMENT_EXCEEDS_PURCHASE_OUTSTANDING'))
  assert.ok(helper.includes('PAYMENT_EXCEEDS_CREDITOR_BALANCE'))
  assert.ok(helper.includes('const nextBalance = roundTo2(creditor.currentBalance + delta)'))
  assert.ok(!helper.includes('Math.max(0, creditor.currentBalance + delta)'))
  assert.ok(helper.includes('if (!matchedPurchase) throw new Error(\'PAYMENT_PURCHASE_NOT_FOUND\')'))
})

test('explicit supplier invoice references cannot silently become unallocated payments', () => {
  assert.ok(helper.includes('if (!matchedPurchase) throw new Error(\'PAYMENT_PURCHASE_NOT_FOUND\')'))
  assert.ok(catchBlock.includes("error?.message === 'PAYMENT_PURCHASE_NOT_FOUND'"))
  assert.ok(catchBlock.includes("code: 'PAYMENT_PURCHASE_NOT_FOUND'"))
  assert.ok(catchBlock.includes('status: 404'))
})

test('supplier payment allocation rejects inconsistent reversals rather than clamping them', () => {
  assert.ok(helper.includes('PAYMENT_PURCHASE_ALLOCATION_CONFLICT'))
  assert.ok(helper.includes('newAmountPaid < -0.009'))
})
