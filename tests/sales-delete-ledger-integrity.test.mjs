import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const deleteStart = source.indexOf("if (action === 'delete')")
const confirmStart = source.indexOf("if (action === 'confirm-sale')", deleteStart)
const deleteBlock = source.slice(deleteStart, confirmStart)

test('sale deletion reverses outstanding due in debtor and party ledgers', () => {
  assert.match(deleteBlock, /const due = roundTo2\(sale\.totalAmount - \(sale\.amountReceived \?\? sale\.amountPaid \?\? 0\)\)/)
  assert.match(deleteBlock, /tx\.debtor\.findMany\([\s\S]*?mode: 'insensitive'/)
  assert.match(deleteBlock, /currentBalance: \{ decrement: due \}/)
  assert.match(deleteBlock, /tx\.party\.findMany\([\s\S]*?mode: 'insensitive'/)
  assert.match(deleteBlock, /currentBalance: \{ decrement: due \}/)
})

test('sale deletion does not trust a potentially stale PAID/RECEIVED status to skip receivable reversal', () => {
  assert.doesNotMatch(deleteBlock, /sale\.paymentStatus !== 'RECEIVED'/)
  assert.match(deleteBlock, /if \(!isCash && due > 0\)/)
})

test('sale deletion validates source and swapped journal lines before posting reversal', () => {
  assert.match(deleteBlock, /assertJEBalance\(originalJE\.lines, `Sale DELETE source/)
  assert.match(deleteBlock, /const reversalLines = originalJE\.lines\.map/)
  assert.match(deleteBlock, /assertJEBalance\(reversalLines, `Sale DELETE reversal/)
  assert.match(deleteBlock, /create: reversalLines/)
})

test('sale deletion refuses ambiguous duplicate debtor or party ledger matches', () => {
  assert.match(deleteBlock, /debtors\.length > 1/)
  assert.match(deleteBlock, /parties\.length > 1/)
})
