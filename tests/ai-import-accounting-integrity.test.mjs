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
  assert.match(route, /requestedPaymentStatus\s*===\s*'PAID'\s*\?\s*totalAmount\s*:\s*0/)
  assert.match(route, /normalizedPaymentStatus:\s*'UNPAID'\s*\|\s*'PARTIAL'\s*\|\s*'PAID'/)
  assert.match(route, /normalizedPaymentStatus\s*=\s*'PARTIAL'/)
})

test('AI-import subledger balances clamp overpayment and exclude cash counterparties', () => {
  assert.match(route, /if \(partyName\.trim\(\)\.toLowerCase\(\) === 'cash'\) return/)
  assert.match(route, /Math\.max\(0, totalAmount - Math\.min\(Math\.max\(amountReceived, 0\), totalAmount\)\)/)
  assert.match(route, /const paid = Math\.min\(Math\.max\(amountPaid, 0\), totalAmount\)/)
})

test('AI-imported PAID and cash purchases are fully settled before persistence', () => {
  const purchaseValidation = route.indexOf("const requestedPaymentStatus = rawPaymentStatus === 'RECEIVED' ? 'PAID' : rawPaymentStatus")
  const purchaseCreate = route.indexOf('const created = await tx.purchase.create', purchaseValidation)
  assert.ok(purchaseValidation >= 0, 'purchase status must be normalized before persistence')
  assert.ok(purchaseCreate > purchaseValidation, 'payment normalization must precede purchase creation')
  const normalization = route.slice(purchaseValidation, purchaseCreate)
  assert.match(normalization, /const isCashPurchase = partyName\.trim\(\)\.toLowerCase\(\) === 'cash'/)
  assert.match(normalization, /if \(isCashPurchase \|\| requestedPaymentStatus === 'PAID'/)
  assert.match(normalization, /normalizedPaymentStatus = 'PAID'/)
  assert.match(normalization, /amountPaid = totalAmount/)
  assert.match(normalization, /normalizedPaymentStatus = 'UNPAID'/)
  assert.match(normalization, /normalizedPaymentStatus = 'PARTIAL'/)
  assert.match(route.slice(purchaseCreate), /paymentStatus: normalizedPaymentStatus/)
  assert.ok(normalization.indexOf('if (amountPaid > totalAmount)') < normalization.indexOf('if (isCashPurchase || requestedPaymentStatus === \'PAID\''))
})

test('AI-imported sales reject overpayments before persistence while allowing exact settlement', () => {
  const amountValidation = route.indexOf("if (roundTo2(amountReceived) > roundTo2(totalAmount))")
  const saleTransaction = route.indexOf("const sale = await db.$transaction", amountValidation)
  const saleCreate = route.indexOf("const created = await tx.sale.create", amountValidation)
  assert.ok(amountValidation >= 0, 'sale overpayment guard must exist')
  assert.ok(saleTransaction > amountValidation, 'overpayment guard must run before transaction')
  assert.ok(saleCreate > amountValidation, 'overpayment guard must run before sale persistence')
  assert.match(route.slice(amountValidation, saleTransaction), /throw new Error\('Sale amount received cannot exceed the sale total/)
  assert.match(route.slice(amountValidation, saleTransaction), /roundTo2\(amountReceived\) > roundTo2\(totalAmount\)/)
  assert.doesNotMatch(route.slice(amountValidation, saleTransaction), /roundTo2\(amountReceived\) >= roundTo2\(totalAmount\)/)
})

test('AI-import customer and supplier balance updates are atomic and tenant-scoped', () => {
  const saleHelper = route.slice(route.indexOf('async function syncImportedSaleBalances'), route.indexOf('async function syncImportedPurchaseBalances'))
  const purchaseHelper = route.slice(route.indexOf('async function syncImportedPurchaseBalances'), route.indexOf('async function handleApplyImport'))
  for (const helper of [saleHelper, purchaseHelper]) {
    assert.ok(helper.includes('updateMany('))
    assert.ok(helper.includes('currentBalance: { increment: due }'))
    assert.ok(helper.includes('where: { id:'))
    assert.ok(helper.includes('tenantId, isDeleted: false'))
    assert.ok(helper.includes('updated.count !== 1'))
    assert.ok(helper.includes('AI_IMPORT_LEDGER_CONFLICT'))
    assert.ok(!helper.includes('currentBalance: roundTo2('))
  }
})
