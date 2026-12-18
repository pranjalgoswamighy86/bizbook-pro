import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/sales/route.ts', 'utf8')
const finalizer = readFileSync('src/lib/sale-finalization.ts', 'utf8')

test('quotation creation persists a draft without posting inventory or accounting', () => {
  const start = route.indexOf("if (action === 'create')")
  const end = route.indexOf('// UPDATE SALE', start)
  const create = route.slice(start, end)
  assert.match(create, /if \(sale\.invoiceStatus !== 'QUOTATION'\)\s*\{\s*await finalizeSaleInTransaction\(tx, sale, access\)/)
  assert.match(create, /action: 'CREATE'/)
})

test('quotation confirmation atomically claims the draft and finalizes only once', () => {
  const start = route.indexOf("if (action === 'confirm-sale')")
  const end = route.indexOf('// LIST SALES', start)
  const confirm = route.slice(start, end)
  assert.match(confirm, /invoiceStatus: 'QUOTATION'/)
  assert.match(confirm, /if \(claimed\.count !== 1\) throw new Error\('SALE_CONFIRM_CONFLICT'\)/)
  assert.match(confirm, /sourceType: 'SALE', sourceId: id/)
  assert.match(confirm, /if \(!existingPostedSaleJE\) await finalizeSaleInTransaction\(tx, confirmedSale, access\)/)
})

test('editing and deleting legacy quotations preserves reversal behavior when a SALE journal exists', () => {
  assert.match(route, /oldSale\.invoiceStatus !== 'QUOTATION' \|\| existingPostedSaleJE/)
  assert.match(route, /sale\.invoiceStatus !== 'QUOTATION' \|\| existingPostedSaleJE/)
})

test('shared finalizer posts inventory, receivables and a balanced journal within the caller transaction', () => {
  assert.match(finalizer, /tx\.inventoryItem\.updateMany/)
  assert.match(finalizer, /tx\.debtor\./)
  assert.match(finalizer, /tx\.party\./)
  assert.match(finalizer, /assertJEBalance\(jeLines/)
  assert.match(finalizer, /tx\.journalEntry\.create/)
})


test('local assistant knowledge explains quotation draft accounting semantics', () => {
  const knowledge = readFileSync('src/lib/bizbook-system-knowledge.ts', 'utf8')
  assert.match(knowledge, /New sales quotations are non-posting drafts/)
  assert.match(knowledge, /never duplicate them during confirmation/)
})
