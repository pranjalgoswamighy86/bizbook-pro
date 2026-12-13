import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const gl = readFileSync('src/lib/gl-posting.ts', 'utf8')
const purchases = readFileSync('src/app/api/purchases/route.ts', 'utf8')
const aiImport = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const invoice = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')

const allocationStart = gl.indexOf('export async function allocatePurchaseAccounting')
const allocationEnd = gl.indexOf('export async function postPurchaseJE', allocationStart)
const allocation = gl.slice(allocationStart, allocationEnd)
const postingStart = gl.indexOf('export async function postPurchaseJE')
const postingEnd = gl.indexOf('// =====================================================================\n// EXPENSE', postingStart)
const posting = gl.slice(postingStart, postingEnd)

test('purchase accounting allocates stock goods to Inventory and service lines to expenses', () => {
  assert.match(allocation, /saleItemType.*SERVICE/)
  assert.match(allocation, /matched\?\.itemType === 'SERVICE'/)
  assert.match(allocation, /inventoryAmount = roundTo2\(inventoryAmount \+ net\)/)
  assert.match(allocation, /expenseAmount = roundTo2\(expenseAmount \+ net\)/)
  assert.match(posting, /accounts\.ensure\(AC\.INVENTORY, 'Inventory', 'Asset'\)/)
  assert.match(posting, /debit: allocation\.inventoryAmount/)
  assert.match(posting, /debit: allocation\.expenseAmount/)
})

test('purchase accounting rejects malformed line payloads instead of silently expensing the full subtotal', () => {
  assert.match(allocation, /PURCHASE_ACCOUNTING_INVALID_ITEMS/)
  assert.match(allocation, /Purchase lines must be an array/)
  assert.match(allocation, /Purchase line data is not valid JSON/)
})

test('purchase line discounts are deducted before inventory or expense allocation', () => {
  assert.match(allocation, /const gross = roundTo2\(qty \* rate\)/)
  assert.match(allocation, /const net = roundTo2\(Math\.max\(0, gross - discount\)\)/)
  assert.match(allocation, /PURCHASE_ACCOUNTING_INVALID_DISCOUNT/)
})

test('purchase line allocation refuses totals that do not reconcile to the purchase subtotal', () => {
  assert.match(allocation, /PURCHASE_ACCOUNTING_SUBTOTAL_MISMATCH/)
  assert.match(allocation, /Math\.abs\(difference\) > 0\.01/)
})

test('manual purchase create and update use the shared inventory-aware GL poster', () => {
  assert.match(purchases, /await postPurchaseJE\(tx, tenantId, access\.userId/)
  assert.match(purchases, /await postPurchaseJE\(tx, access\.tenantId, access\.userId/)
  assert.match(purchases, /items: purchase\.items/)
})

test('AI Import and invoice auto-save pass the original purchase lines to shared GL posting', () => {
  assert.match(aiImport, /await postPurchaseJE\(tx, tid, uid, \{[\s\S]{0,700}items: created\.items/)
  assert.match(invoice, /await postPurchaseJE\(tx, authorizedTenantId, auth\.userId, \{[\s\S]{0,700}items: purchase\.items/)
})
test('manual purchase UI explicitly preserves goods versus service classification', () => {
  const ui = readFileSync('src/components/modules/purchase-register.tsx', 'utf8')
  assert.match(ui, /saleItemType: 'GOODS' \| 'SERVICE'/)
  assert.match(ui, /SelectItem value="GOODS">Goods \/ Stock/)
  assert.match(ui, /SelectItem value="SERVICE">Service \/ Non-stock/)
  assert.match(ui, /updateItem\(idx, 'saleItemType', v\)/)
  assert.match(ui, /inv\.itemType === 'SERVICE' \? 'SERVICE' : 'GOODS'/)
})
