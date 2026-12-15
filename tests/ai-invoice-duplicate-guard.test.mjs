import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('AI invoice auto-save checks same-supplier invoice duplicates within the Indian financial year before writes', () => {
  const source = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')
  const transactionStart = source.indexOf('const { purchase, inventoryUpdates } = await db.$transaction')
  const duplicateLookup = source.indexOf('const duplicatePurchase = await tx.purchase.findFirst', transactionStart)
  const purchaseCreate = source.indexOf('const purchase = await tx.purchase.create', transactionStart)
  assert.ok(transactionStart >= 0)
  assert.ok(duplicateLookup > transactionStart && duplicateLookup < purchaseCreate, 'duplicate check must precede purchase, stock and ledger writes')
  assert.ok(source.includes('tenantId: authorizedTenantId'))
  assert.ok(source.includes('isDeleted: false'))
  assert.ok(source.includes("invoiceNumber: { equals: invoiceNumber, mode: 'insensitive' }"))
  assert.ok(source.includes('date: { gte: financialYearStart, lt: financialYearEnd }'))
  assert.ok(source.includes('partyGst: { equals: supplierGstKey, mode:'))
  assert.ok(source.includes('partyName: { equals: partyName, mode:'))
  assert.ok(source.includes('AI_INVOICE_DUPLICATE:'))
  assert.ok(source.includes("code: 'DUPLICATE_PURCHASE_INVOICE'"))
})

test('AI invoice auto-save uses serializable isolation and reports a concurrent save conflict', () => {
  const source = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')
  assert.ok(source.includes("}, { isolationLevel: 'Serializable' })"))
  assert.ok(source.includes("if (saveErrorCode === 'P2034')"))
  assert.ok(source.includes("code: 'PURCHASE_SAVE_CONFLICT'"))
})
