import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const createStart = source.indexOf("if (action === 'create')")
const updateStart = source.indexOf("if (action === 'update')", createStart)
const deleteStart = source.indexOf("if (action === 'delete')", updateStart)
const createBlock = source.slice(createStart, updateStart)
const updateBlock = source.slice(updateStart, deleteStart)

test('purchase create computes weighted-average cost instead of repricing all stock at latest rate', () => {
  assert.ok(createBlock.includes('const receivedQuantity = Number(item.qty || 0)'))
  assert.ok(createBlock.includes('(existingItem.currentStock * existingItem.purchasePrice) + (receivedQuantity * receivedUnitCost)'))
  assert.ok(createBlock.includes('const purchasePrice = newStock > 0'))
  assert.ok(createBlock.includes('value: roundTo2(newStock * purchasePrice)'))
  assert.ok(!createBlock.includes('const purchasePrice = roundTo2(item.rate || existingItem.purchasePrice)'))
})

test('purchase update recomputes weighted-average cost after reversing old lines', () => {
  assert.ok(updateBlock.includes('(existingItem.currentStock * existingItem.purchasePrice) + (quantity * receivedUnitCost)'))
  assert.ok(updateBlock.includes('value: roundTo2(newStock * purchasePrice)'))
  assert.ok(updateBlock.includes('existingItem.currentStock = newStock'))
  assert.ok(updateBlock.includes('existingItem.purchasePrice = purchasePrice'))
  assert.ok(!updateBlock.includes('data: { currentStock: { increment: quantity }, purchasePrice, version: { increment: 1 } }'))
})

test('purchase weighted-average valuation rejects invalid received costs', () => {
  assert.ok(createBlock.includes('PURCHASE_INVALID_INVENTORY_COST'))
  assert.ok(updateBlock.includes('PURCHASE_UPDATE_INVALID_COST'))
  assert.ok(createBlock.includes('!Number.isFinite(receivedUnitCost) || receivedUnitCost < 0'))
  assert.ok(updateBlock.includes('!Number.isFinite(receivedUnitCost) || receivedUnitCost < 0'))
})

test('inventory failures abort purchase writes instead of committing a purchase without stock updates', () => {
  assert.ok(!createBlock.includes("catch (invError)"))
  assert.ok(!updateBlock.includes("catch (invError)"))
  assert.ok(createBlock.includes('PURCHASE_STOCK_CONFLICT'))
  assert.ok(updateBlock.includes('PURCHASE_UPDATE_STOCK_CONFLICT'))
})


test('purchase stock receipt and reversal exclude service-classified lines', () => {
  const createLoop = createBlock.slice(createBlock.indexOf('for (const item of items)'))
  assert.ok(createLoop.includes("if (item.saleItemType === 'SERVICE') continue"))
  assert.ok(createLoop.includes("if (existingItem.itemType === 'SERVICE') continue"))
  assert.ok(updateBlock.includes("item.saleItemType === 'SERVICE'"))
  assert.ok(updateBlock.includes("existingItem.itemType === 'SERVICE'"))
  assert.ok(updateBlock.includes("saleItemType: String(item?.saleItemType || '').trim().toUpperCase()"))
})


test('purchase create rolls back when journal-entry posting fails instead of swallowing the error', () => {
  const journalStart = createBlock.indexOf('// ===== AUTO-POST JOURNAL ENTRY (Double-Entry) =====')
  const paymentStart = createBlock.indexOf('// v4.159: Create Payment record', journalStart)
  const journalBlock = createBlock.slice(journalStart, paymentStart)
  assert.ok(journalBlock.includes('assertJEBalance(jeLines'))
  assert.ok(journalBlock.includes('await tx.journalEntry.create'))
  assert.ok(!journalBlock.includes('catch (jeError)'))
  assert.ok(!journalBlock.includes("recordWarning('journal-entry'"))
})


test('purchase create rolls back when payment-register creation fails', () => {
  const paymentStart = createBlock.indexOf('// v4.159: Create Payment record')
  const auditStart = createBlock.indexOf('// Audit log participates in the same transaction', paymentStart)
  const paymentBlock = createBlock.slice(paymentStart, auditStart)
  assert.ok(paymentBlock.includes('await tx.payment.create'))
  assert.ok(!paymentBlock.includes('catch (payErr)'))
  assert.ok(!paymentBlock.includes("recordWarning('payment'"))
})


test('purchase create rolls back when supplier creditor or party balance synchronization fails', () => {
  const payableStart = createBlock.indexOf('// ===== AUTO PAYABLES UPDATE =====')
  const partyStart = createBlock.indexOf('// ===== AUTO PARTY GET-OR-CREATE =====', payableStart)
  const journalStart = createBlock.indexOf('// ===== AUTO-POST JOURNAL ENTRY (Double-Entry) =====', partyStart)
  const payableBlock = createBlock.slice(payableStart, journalStart)
  assert.ok(payableBlock.includes('await tx.creditor.updateMany'))
  assert.ok(payableBlock.includes('await tx.creditor.create'))
  assert.ok(payableBlock.includes('await tx.party.updateMany'))
  assert.ok(payableBlock.includes('await tx.party.create'))
  assert.ok(!payableBlock.includes('catch (payableError)'))
  assert.ok(!payableBlock.includes('catch (partyError)'))
  assert.ok(!payableBlock.includes("recordWarning('payables'"))
  assert.ok(!payableBlock.includes("recordWarning('party'"))
})
