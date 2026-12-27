import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

import gstUtils from '../.test-build/gst-utils.js'
const einvoice = readFileSync('src/app/api/einvoice/route.ts', 'utf8')
const ewayBill = readFileSync('src/app/api/eway-bill/route.ts', 'utf8')

test('shared GST discount allocator validates inputs and reconciles rounded lines', () => {
  const { allocateInvoiceDiscountToItems, roundTo2 } = gstUtils
  const items = Array.from({ length: 4 }, () => ({ qty: 1, rate: 0.01 }))
  assert.throws(() => allocateInvoiceDiscountToItems(items, -1), /percent/)
  assert.throws(() => allocateInvoiceDiscountToItems(items, 101), /percent/)
  assert.throws(() => allocateInvoiceDiscountToItems(items, 50, 10), /does not reconcile/)
  const result = allocateInvoiceDiscountToItems(items, 50, 0.04)
  assert.equal(result.invoiceDiscount, 0.02)
  assert.ok(result.lineDiscounts.every(amount => amount >= 0 && amount <= 0.01))
  assert.equal(roundTo2(result.lineDiscounts.reduce((sum, amount) => sum + amount, 0)), 0.02)
})

test('e-invoice payload uses combined item and prorated invoice discounts before tax', () => {
  assert.match(einvoice, /allocateInvoiceDiscountToItems\(/)
  assert.match(einvoice, /const discount = discountAllocation\.lineDiscounts\[idx\]/)
  assert.ok(einvoice.includes('if (Math.abs(calculatedGstTotal - roundTo2(sale.gstAmount || 0)) > 0.5)'))
  assert.ok(!einvoice.includes('if (Math.abs(calculatedGstTotal - roundTo2(sale.gstAmount || 0)) > 1)'))
  assert.match(einvoice, /Math\.abs\(invoiceTotals\.rndOffAmt\) > 0\.5/)
  assert.match(einvoice, /does not reconcile/)
})

test('direct E-Way Bill taxable values include sale-level discounts and GST splits reconcile', () => {
  assert.match(ewayBill, /allocateInvoiceDiscountToItems\(/)
  assert.match(ewayBill, /discountAllocation\.lineDiscounts\[idx\]/)
  assert.match(ewayBill, /calculateItemGST\(1, item\.taxableValue, item\.gstRate, 0, isInterState\)/)
  assert.match(ewayBill, /splitGSTAmount\(roundTo2\(sale\.gstAmount \|\| 0\), isInterState\)/)
  assert.match(ewayBill, /Math\.abs\(calculatedItemTax - roundTo2\(sale\.gstAmount \|\| 0\)\) > 0\.5/)
  assert.match(ewayBill, /Calculated item GST does not reconcile/)
})

test('direct live IRP submission applies the same invoice-level discount allocation as manual payload generation', () => {
  const submitBlock = einvoice.slice(einvoice.indexOf("if (action === 'submit-to-irp')"))
  assert.match(submitBlock, /allocateInvoiceDiscountToItems\(/)
  assert.match(submitBlock, /Number\(sale\.discountPercent \|\| 0\)/)
  assert.match(submitBlock, /sale\.subtotal/)
  assert.match(submitBlock, /const discount = discountAllocation\.lineDiscounts\[i\]/)
  assert.match(submitBlock, /getItemGstRate\(item\),\s*discount,\s*interState/)
  assert.match(submitBlock, /Discount: roundTo2\(discount\)/)
  assert.match(submitBlock, /status: 422/)
})
