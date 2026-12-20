import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const route = readFileSync('src/app/api/payments/route.ts', 'utf8')
const reversalStart = route.indexOf('async function reverseOriginalPaymentJE')
const reversalEnd = route.indexOf('async function applyPaymentToCreditorAndPurchase', reversalStart)
const reversal = route.slice(reversalStart, reversalEnd)
const catchBlock = route.slice(route.lastIndexOf('} catch (error: any)'))

test('payment reversal detects ambiguous legacy journal entries instead of guessing', () => {
  assert.ok(reversal.includes('tx.journalEntry.findMany({'))
  assert.ok(reversal.includes("where: { sourceType: 'PAYMENT', sourceId: paymentId, tenantId }"))
  assert.ok(reversal.includes('if (originalJEs.length > 1)'))
  assert.ok(reversal.includes("throw new Error('PAYMENT_JOURNAL_AMBIGUOUS')"))
})

test('payment reversal marks the original entry reversed before creating its reversal', () => {
  const markReversed = reversal.indexOf("data: { sourceType: 'PAYMENT_REVERSED' }")
  const createReversal = reversal.indexOf('await createBalancedJournalEntry(tx, {')
  assert.ok(markReversed >= 0, 'original JE must be marked as reversed')
  assert.ok(createReversal > markReversed, 'reversal must be posted only after claiming the original')
  assert.ok(reversal.includes("throw new Error('PAYMENT_JOURNAL_ALREADY_REVERSED')"))
})

test('payment reversal claim is tenant- and source-scoped and conditional', () => {
  assert.ok(reversal.includes("where: { id: originalJE.id, sourceType: 'PAYMENT', sourceId: paymentId, tenantId }"))
  assert.ok(reversal.includes('if (claimed.count !== 1)'))
})

test('payment update and delete both use the guarded reversal helper', () => {
  const updateStart = route.indexOf("if (action === 'update')")
  const deleteStart = route.indexOf("if (action === 'delete')")
  const listStart = route.indexOf("if (action === 'list')")
  const updateBlock = route.slice(updateStart, deleteStart)
  const deleteBlock = route.slice(deleteStart, listStart)
  assert.ok(updateBlock.includes('await reverseOriginalPaymentJE(tx, access.tenantId, access.userId, id)'))
  assert.ok(deleteBlock.includes('await reverseOriginalPaymentJE(tx, access.tenantId, access.userId, id)'))
})

test('ambiguous legacy payments and concurrent reversal conflicts return HTTP 409', () => {
  assert.ok(catchBlock.includes("error?.message === 'PAYMENT_JOURNAL_AMBIGUOUS'"))
  assert.ok(catchBlock.includes("code: 'PAYMENT_JOURNAL_AMBIGUOUS'"))
  assert.ok(catchBlock.includes("error?.message === 'PAYMENT_JOURNAL_ALREADY_REVERSED'"))
  assert.ok(catchBlock.includes("code: 'PAYMENT_JOURNAL_CONFLICT'"))
  assert.ok(catchBlock.includes('status: 409'))
})

test('payment posting refuses inactive or incorrectly classified ledger accounts', () => {
  const start = route.indexOf('async function ensureAccount')
  const end = route.indexOf('async function postPaymentJE', start)
  const ensure = route.slice(start, end)
  assert.ok(ensure.includes("acc.type !== type || !acc.isActive"))
  assert.ok(ensure.includes("throw new Error('PAYMENT_ACCOUNT_CONFIGURATION_INVALID')"))
  assert.ok(catchBlock.includes("error?.message === 'PAYMENT_ACCOUNT_CONFIGURATION_INVALID'"))
  assert.ok(catchBlock.includes("code: 'PAYMENT_ACCOUNT_CONFIGURATION_INVALID'"))
  assert.ok(catchBlock.includes('status: 409'))
})
