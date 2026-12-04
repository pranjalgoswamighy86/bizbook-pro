import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/ai-import/route.ts', 'utf8')

test('AI-imported sales are marked confirmed and included in confirmed-only reporting', () => {
  assert.match(route, /invoiceStatus:\s*'CONFIRMED'/)
  assert.doesNotMatch(route, /invoiceStatus:\s*'INVOICE'/)
})

test('AI-import sales and purchases synchronize party subledger balances in the same transaction as GL and stock', () => {
  assert.match(route, /syncImportedSaleBalances\(tx,\s*tid,/)
  assert.match(route, /syncImportedPurchaseBalances\(tx,\s*tid,/)
  assert.match(route, /async function syncImportedSaleBalances\([\s\S]*?tx\.debtor\.findFirst[\s\S]*?tx\.party\.findFirst/)
  assert.match(route, /async function syncImportedPurchaseBalances\([\s\S]*?tx\.creditor\.findFirst[\s\S]*?tx\.party\.findFirst/)
  assert.match(route, /type:\s*party\.type\s*===\s*'SUPPLIER'\s*\?\s*'BOTH'\s*:\s*party\.type/)
  assert.match(route, /type:\s*party\.type\s*===\s*'CUSTOMER'\s*\?\s*'BOTH'\s*:\s*party\.type/)
  assert.match(route, /where:\s*\{\s*tenantId,\s*name:\s*partyName,\s*isDeleted:\s*false\s*\}/)
})

test('AI-import payment statuses normalize paid states and derive settled amounts', () => {
  assert.match(route, /rawPaymentStatus\s*=\s*String\(s\.paymentStatus\s*\|\|\s*'PENDING'\)/)
  assert.match(route, /paymentStatus\s*===\s*'RECEIVED'\s*\?\s*totalAmount\s*:\s*0/)
  assert.match(route, /rawPaymentStatus\s*=\s*String\(p\.paymentStatus\s*\|\|\s*'UNPAID'\)/)
  assert.match(route, /paymentStatus\s*===\s*'PAID'\s*\?\s*totalAmount\s*:\s*0/)
})

test('AI-import subledger balances clamp overpayment and exclude cash counterparties', () => {
  assert.match(route, /if \(partyName\.trim\(\)\.toLowerCase\(\) === 'cash'\) return/)
  assert.match(route, /Math\.max\(0, totalAmount - Math\.min\(Math\.max\(amountReceived, 0\), totalAmount\)\)/)
  assert.match(route, /const paid = Math\.min\(Math\.max\(amountPaid, 0\), totalAmount\)/)
})

test('AI-imported PAID and cash purchases are fully settled before persistence', () => {
  assert.match(route, /const isCashPurchase = partyName\\.trim\\(\\)\\.toLowerCase\\(\\) === 'cash'/)
  assert.match(route, /const normalizedPaymentStatus = isCashPurchase \\? 'PAID' : paymentStatus/)
  assert.match(route, /if \\(normalizedPaymentStatus === 'PAID'\\) amountPaid = totalAmount/)
  assert.match(route, /paymentStatus: normalizedPaymentStatus/)
  assert.ok(route.indexOf('if (amountPaid > totalAmount)') < route.indexOf('if (normalizedPaymentStatus === \'PAID\') amountPaid = totalAmount'))
})
