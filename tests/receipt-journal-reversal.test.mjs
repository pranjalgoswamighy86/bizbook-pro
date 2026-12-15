import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/receipts/route.ts', 'utf8')
const accounting = readFileSync('src/lib/receipt-accounting.ts', 'utf8')
const reversalStart = accounting.indexOf('export async function reverseOriginalReceiptJE')
const reversalEnd = accounting.indexOf('export async function applyReceiptToDebtorAndSale', reversalStart)
const reversal = accounting.slice(reversalStart, reversalEnd)
const catchBlock = route.slice(route.lastIndexOf('} catch (error: any)'))

test('receipt reversal detects ambiguous legacy journal entries instead of guessing', () => {
  assert.ok(reversal.includes('tx.journalEntry.findMany({'))
  assert.ok(reversal.includes("where: { sourceType: 'RECEIPT', sourceId: receiptId, tenantId }"))
  assert.ok(reversal.includes("if (originalJEs.length > 1)"))
  assert.ok(reversal.includes("throw new Error('RECEIPT_JOURNAL_AMBIGUOUS')"))
})

test('receipt reversal marks the original entry reversed before creating its reversal', () => {
  const markReversed = reversal.indexOf("data: { sourceType: 'RECEIPT_REVERSED' }")
  const createReversal = reversal.indexOf('await tx.journalEntry.create({')
  assert.ok(markReversed >= 0, 'original JE must be marked as reversed')
  assert.ok(createReversal > markReversed, 'reversal must be posted only after claiming the original')
  assert.ok(reversal.includes("throw new Error('RECEIPT_JOURNAL_ALREADY_REVERSED')"))
})

test('receipt reversal claim is tenant- and source-scoped and conditional', () => {
  assert.ok(reversal.includes("where: { id: originalJE.id, sourceType: 'RECEIPT', sourceId: receiptId, tenantId }"))
  assert.ok(reversal.includes('if (claimed.count !== 1)'))
})

test('receipt update and delete both use the guarded reversal helper', () => {
  const updateStart = route.indexOf("if (action === 'update')")
  const deleteStart = route.indexOf("if (action === 'delete')")
  const listStart = route.indexOf("if (action === 'list')")
  const updateBlock = route.slice(updateStart, deleteStart)
  const deleteBlock = route.slice(deleteStart, listStart)
  assert.ok(updateBlock.includes('await reverseOriginalReceiptJE(tx, access.tenantId, access.userId, id)'))
  assert.ok(deleteBlock.includes('await reverseOriginalReceiptJE(tx, access.tenantId, access.userId, id)'))
})

test('ambiguous legacy receipts and concurrent reversal conflicts return HTTP 409', () => {
  assert.ok(catchBlock.includes("error?.message === 'RECEIPT_JOURNAL_AMBIGUOUS'"))
  assert.ok(catchBlock.includes("code: 'RECEIPT_JOURNAL_AMBIGUOUS'"))
  assert.ok(catchBlock.includes("error?.message === 'RECEIPT_JOURNAL_ALREADY_REVERSED'"))
  assert.ok(catchBlock.includes("code: 'RECEIPT_JOURNAL_CONFLICT'"))
  assert.ok(catchBlock.includes('status: 409'))
})

test('receipt reversal validates posted source lines and the swapped reversal before claiming', () => {
  assert.ok(reversal.includes("originalJE.isPosted !== true"))
  assert.ok(reversal.includes("originalJE.lines.length < 2"))
  assert.ok(reversal.includes("throw new Error('RECEIPT_JOURNAL_INVALID')"))
  assert.ok(reversal.includes('assertJEBalance(sourceLines'))
  assert.ok(reversal.includes('assertJEBalance(reversalLines'))
  assert.ok(reversal.indexOf('assertJEBalance(reversalLines') < reversal.indexOf("data: { sourceType: 'RECEIPT_REVERSED' }"))
})

test('invalid receipt journals are blocked with HTTP 409 for safe reconciliation', () => {
  assert.ok(catchBlock.includes("error?.message === 'RECEIPT_JOURNAL_INVALID'"))
  assert.ok(catchBlock.includes("code: 'RECEIPT_JOURNAL_INVALID'"))
  assert.ok(catchBlock.includes('status: 409'))
})


test('receipt update normalizes persisted amounts to paise before posting', () => {
  const updateStart = route.indexOf("if (action === 'update')")
  const deleteStart = route.indexOf("if (action === 'delete')")
  const updateBlock = route.slice(updateStart, deleteStart)
  assert.ok(updateBlock.includes('data.amount = roundTo2(Number(data.amount))'))
  assert.ok(updateBlock.includes('data.amount <= 0'))
  assert.ok(updateBlock.includes('Amount must be a positive number after rounding to two decimal places'))
})

test('receipt allocation refuses to update a concurrently soft-deleted invoice', () => {
  assert.ok(accounting.includes('where: { id: sale.id, tenantId, isDeleted: false, version: sale.version }'))
})
