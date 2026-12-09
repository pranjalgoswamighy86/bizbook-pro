import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const sales = readFileSync('src/app/api/sales/route.ts', 'utf8')
const purchases = readFileSync('src/app/api/purchases/route.ts', 'utf8')

test('sale update claims each original journal entry after creating its reversal', () => {
  const start = sales.indexOf('// v6.28.6: CRITICAL FIX — reverse ALL existing SALE JEs')
  const end = sales.indexOf('// v6.28.6: Fix C-3', start)
  const block = sales.slice(start, end)
  assert.match(block, /findMany\([\s\S]*sourceType: 'SALE'[\s\S]*\)/)
  assert.match(block, /sourceType: 'SALE_REVERSED'/)
  assert.match(block, /if \(claimed\.count !== 1\)/)
})

test('sale delete claims original journal entries so they cannot be reversed twice', () => {
  const start = sales.indexOf('// v6.28.6: Reverse ALL existing SALE JEs', sales.indexOf("if (action === 'delete')"))
  const end = sales.indexOf('// Soft-delete the sale', start)
  const block = sales.slice(start, end)
  assert.match(block, /findMany\([\s\S]*sourceType: 'SALE'[\s\S]*\)/)
  assert.match(block, /sourceType: 'SALE_REVERSED'/)
  assert.match(block, /if \(claimed\.count !== 1\)/)
})

test('purchase update reverses and claims every active purchase journal entry before reposting', () => {
  const start = purchases.indexOf('// v6.28.0: CRITICAL FIX — reverse the original auto-posted Journal Entry')
  const end = purchases.indexOf('catch (jeError)', start)
  const block = purchases.slice(start, end)
  assert.match(block, /findMany\([\s\S]*sourceType: 'PURCHASE'[\s\S]*\)/)
  assert.match(block, /sourceType: 'PURCHASE_REVERSED'/)
  assert.match(block, /if \(claimed\.count !== 1\)/)
  assert.match(block, /sourceType: 'PURCHASE',[\s\S]*sourceId: purchase\.id/)
})

test('purchase delete reverses and claims every active purchase journal entry before soft deletion', () => {
  const start = purchases.indexOf("if (action === 'delete')")
  const end = purchases.indexOf("if (action === 'list')", start)
  const block = purchases.slice(start, end)
  assert.match(block, /findMany\([\s\S]*sourceType: 'PURCHASE'[\s\S]*\)/)
  assert.match(block, /sourceType: 'PURCHASE_REVERSED'/)
  assert.match(block, /if \(claimed\.count !== 1\)/)
})

test('purchase update aborts the transaction when journal reversal or reposting fails', () => {
  const start = purchases.indexOf('// v6.28.0: CRITICAL FIX — reverse the original auto-posted Journal Entry')
  const end = purchases.indexOf('catch (jeError)', start)
  const block = purchases.slice(end, purchases.indexOf('await tx.auditLog.create', end))
  assert.match(block, /recordWarning\('journal-entry', jeError\)/)
  assert.match(block, /throw jeError/)
})
