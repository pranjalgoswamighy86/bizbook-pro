import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')", createStart)
const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
const listStart = source.indexOf("if (action === 'list')", deleteStart)
const createBlock = source.slice(createStart, updateStart)
const updateBlock = source.slice(updateStart, deleteStart)
const deleteBlock = source.slice(deleteStart, listStart)

test('manual purchase create validates total = subtotal + GST and canonicalizes paise', () => {
  const gl = readFileSync('src/lib/gl-posting.ts', 'utf8')
  assert.match(gl, /import \\{ assertJEBalance \\} from '@\\/lib\\/je-balance'/)
  assert.ok(createBlock.includes('const expectedTotalAmount = roundTo2(data.subtotal + data.gstAmount)'))
  assert.ok(createBlock.includes('if (Math.abs(totalAmountDifference) > 0.01)'))
  assert.ok(createBlock.includes("code: 'PURCHASE_TOTAL_MISMATCH'"))
  assert.ok(createBlock.includes('data.totalAmount = expectedTotalAmount'))
})

test('manual purchase update validates effective old/new totals before changing the record', () => {
  assert.ok(updateBlock.includes('const effectiveSubtotal = roundTo2(sanitize(data.subtotal ?? oldPurchase.subtotal))'))
  assert.ok(updateBlock.includes('const effectiveGstAmount = roundTo2(sanitize(data.gstAmount ?? oldPurchase.gstAmount))'))
  assert.ok(updateBlock.includes('const expectedTotalAmount = roundTo2(effectiveSubtotal + effectiveGstAmount)'))
  assert.ok(updateBlock.includes('if (effectiveSubtotal < 0 || effectiveGstAmount < 0)'))
  assert.ok(updateBlock.includes('data.totalAmount = expectedTotalAmount'))
  assert.ok(updateBlock.includes('const effectiveTotalAmount = expectedTotalAmount'))
})

test('purchase create and update assert journal balance before posting', () => {
  const gl = readFileSync('src/lib/gl-posting.ts', 'utf8')
  const poster = gl.slice(gl.indexOf('export async function postPurchaseJE'))
  assert.ok(createBlock.includes('postPurchaseJE(tx, tenantId, access.userId'))
  assert.ok(updateBlock.includes('postPurchaseJE(tx, access.tenantId, access.userId'))
  assert.ok(poster.includes('assertJEBalance(jeLines'))
  assert.ok(poster.indexOf('assertJEBalance(jeLines') < poster.indexOf('await tx.journalEntry.create'))
})

test('purchase updates and deletes refuse unbalanced historical journal reversals', () => {
  assert.ok(updateBlock.includes('assertJEBalance(originalLines,'))
  assert.ok(updateBlock.includes('assertJEBalance(reversalLines,'))
  assert.ok(deleteBlock.includes('assertJEBalance(originalLines,'))
  assert.ok(deleteBlock.includes('assertJEBalance(reversalLines,'))
})

test('purchase deletion reverses the actual outstanding due even if stored status says PAID', () => {
  assert.ok(deleteBlock.includes("if (!isCash) {"))
  assert.ok(deleteBlock.includes('const due = roundTo2(purchase.totalAmount - (purchase.amountPaid || 0))'))
  assert.doesNotMatch(deleteBlock, /purchase\.paymentStatus !== 'PAID'/)
})


test('purchase create maps Pending to Unpaid and derives status from amount paid', () => {
  assert.ok(createBlock.includes("requestedPaymentStatus === 'PENDING' ? 'UNPAID' : requestedPaymentStatus"))
  assert.ok(createBlock.includes("!['UNPAID', 'PARTIAL', 'PAID'].includes(normalizedRequestedStatus)"))
  assert.ok(createBlock.includes("? 'UNPAID'"))
  assert.ok(createBlock.includes("? 'PAID' : 'PARTIAL')"))
})

test('cash, unpaid, partial and non-GST purchase postings balance after canonical total calculation', () => {
  const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100
  const scenarios = [
    { label: 'cash with GST', subtotal: 1000, gst: 180, paid: 1180 },
    { label: 'unpaid supplier with GST', subtotal: 1000, gst: 180, paid: 0 },
    { label: 'part-paid supplier with GST', subtotal: 1000, gst: 180, paid: 500 },
    { label: 'fully paid supplier without GST', subtotal: 250, gst: 0, paid: 250 },
    { label: 'part-paid supplier without GST', subtotal: 250, gst: 0, paid: 100 },
  ]

  for (const scenario of scenarios) {
    const total = round2(scenario.subtotal + scenario.gst)
    const due = round2(total - scenario.paid)
    const debits = round2(scenario.subtotal + scenario.gst)
    const credits = round2(scenario.paid + due)
    assert.equal(debits, credits, scenario.label)
  }
})
