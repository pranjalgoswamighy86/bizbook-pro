import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const importSource = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
const glSource = readFileSync('src/lib/gl-posting.ts', 'utf8')
const syncStart = importSource.indexOf('async function syncInventoryForImportedSale')
const syncEnd = importSource.indexOf('async function syncInventoryForImportedPurchase', syncStart)
const syncBlock = importSource.slice(syncStart, syncEnd)
const salesStart = importSource.indexOf('// SALES — transactional + GL posting + dedup')
const purchasesStart = importSource.indexOf('// PURCHASES — transactional + GL posting + dedup', salesStart)
const salesBlock = importSource.slice(salesStart, purchasesStart)
const postSaleStart = glSource.indexOf('export async function postSaleJE')
const postPurchaseStart = glSource.indexOf('export async function postPurchaseJE', postSaleStart)
const postSaleBlock = glSource.slice(postSaleStart, postPurchaseStart)

test('AI-import sale stock decrement calculates COGS from the same inventory valuation reduction', () => {
  assert.match(syncBlock, /Promise<\{ adjusted: number; cogsAmount: number \}>/)
  assert.match(syncBlock, /const unitCost = Number\(existingItem\.purchasePrice\)/)
  assert.match(syncBlock, /Number\.isFinite\(unitCost\) \|\| unitCost < 0/)
  assert.match(syncBlock, /const inventoryValueReduction = roundTo2\(qty \* unitCost\)/)
  assert.match(syncBlock, /cogsAmount = roundTo2\(cogsAmount \+ inventoryValueReduction\)/)
  assert.match(syncBlock, /value: \{ decrement: inventoryValueReduction \}/)
  assert.match(syncBlock, /return \{ adjusted, cogsAmount \}/)
})

test('AI-import sale posts COGS only after stock synchronization in the same transaction', () => {
  const inventoryCall = salesBlock.indexOf('const inventorySync = await syncInventoryForImportedSale(tx, tid, saleItems)')
  const journalCall = salesBlock.indexOf('await postSaleJE(tx, tid, uid, {')
  assert.ok(inventoryCall >= 0 && journalCall > inventoryCall)
  assert.match(salesBlock, /cogsAmount: inventorySync\.cogsAmount/)
  assert.match(salesBlock, /await syncImportedSaleBalances\(tx, tid, partyName/)
})

test('shared sale journal posts balanced COGS and inventory relief with tenant account codes', () => {
  assert.match(glSource, /COST_OF_GOODS_SOLD: '50100'/)
  assert.match(glSource, /INVENTORY: '10400'/)
  assert.match(postSaleBlock, /cogsAmount\?: number \| null/)
  assert.match(postSaleBlock, /accounts\.ensure\(AC\.COST_OF_GOODS_SOLD, 'Cost of Goods Sold', 'Expense'\)/)
  assert.match(postSaleBlock, /accounts\.ensure\(AC\.INVENTORY, 'Inventory', 'Asset'\)/)
  assert.match(postSaleBlock, /debit: cogsAmount, credit: 0/)
  assert.match(postSaleBlock, /debit: 0, credit: cogsAmount/)
  assert.match(postSaleBlock, /assertJEBalance\(jeLines, `AI-Import Sale CREATE/)
})

test('service and unknown items do not create inventory cost relief', () => {
  assert.match(syncBlock, /if \(item\.saleItemType === 'SERVICE'\) continue/)
  const existingBranchEnd = syncBlock.indexOf('    } else {', syncBlock.indexOf('if (existingItem)'))
  const unknownBranch = syncBlock.slice(existingBranchEnd)
  assert.doesNotMatch(unknownBranch, /cogsAmount\s*\+=/)
})
