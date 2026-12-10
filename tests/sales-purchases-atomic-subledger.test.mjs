import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const sales = readFileSync('src/app/api/sales/route.ts', 'utf8')
const purchases = readFileSync('src/app/api/purchases/route.ts', 'utf8')

test('sales and purchases use atomic tenant-scoped subledger balance writes', () => {
  for (const [name, source] of [['sales', sales], ['purchases', purchases]]) {
    assert.doesNotMatch(source, /(?:debtor|creditor|party)\\.update\\(\\{[\\s\\S]{0,250}?currentBalance: roundTo2\\(/,
      name + ' must not use stale read/compute/write balance updates')
    const writes = [...source.matchAll(/(?:debtor|creditor|party)\\.updateMany\\(/g)]
    assert.ok(writes.length > 0, name + ' must use conditional balance updates')
    for (const match of writes) {
      const block = source.slice(match.index, match.index + 450)
      assert.match(block, /tenantId: access\\.tenantId/)
      assert.match(block, /isDeleted: false/)
    }
  }
})

test('purchase supplier address and GST updates do not overwrite existing values with empty input', () => {
  assert.match(purchases, /address: data\\.partyAddress \\|\\| undefined/)
  assert.match(purchases, /gstNumber: data\\.partyGst \\|\\| undefined/)
})

test('purchase stock create and delete prefer exact names and only use unique HSN fallbacks', () => {
  assert.ok(purchases.includes('const exactNameMatch = allItems.find(i => i.name.trim().toLowerCase() === normalizedItemName)'))
  assert.ok(purchases.includes('const hsnMatches = item.hsn ? allItems.filter(i => i.hsnCode === item.hsn) : []'))
  assert.ok(purchases.includes('exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)'))
  assert.ok(purchases.includes('const exactNameMatch = inventoryRows.find((row) => row.name.trim().toLowerCase() === normalizedItemName)'))
  assert.ok(purchases.includes('const hsnMatches = item.hsn ? inventoryRows.filter((row) => row.hsnCode === item.hsn) : []'))
  assert.ok(purchases.includes('exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)'))
  assert.doesNotMatch(purchases, /\\.find\\(\\w+ =>[\\s\\S]{0,180}?\\.name\\.toLowerCase\\(\\)[\\s\\S]{0,100}?\\|\\|[\\s\\S]{0,100}?\\.hsnCode/)
})

test('purchase update helper uses exact names and only a unique HSN fallback', () => {
  assert.ok(purchases.includes('const findPurchaseInventoryItem = (item: any) => {'))
  assert.ok(purchases.includes('const exactNameMatch = updateInventoryCandidates.find((row) => row.name.trim().toLowerCase() === normalizedItemName)'))
  assert.ok(purchases.includes('const hsnMatches = item.hsn ? updateInventoryCandidates.filter((row) => row.hsnCode === item.hsn) : []'))
  assert.ok(purchases.includes('return hsnMatches.length === 1 ? hsnMatches[0] : undefined'))
  assert.equal((purchases.match(/findPurchaseInventoryItem\\(item\\)/g) || []).length, 2)
  assert.match(purchases, /existingItem\\.currentStock -= quantity/)
  assert.match(purchases, /existingItem\\.currentStock \\+= quantity/)
  assert.match(purchases, /updateInventoryCandidates\\.push\\(createdItem\\)/)
})

test('purchase updates only reconcile stock when inventory-affecting item fields change', () => {
  const updateStart = purchases.indexOf("if (action === 'update')")
  const deleteStart = purchases.indexOf("if (action === 'delete')", updateStart)
  const updateBlock = purchases.slice(updateStart, deleteStart)
  assert.ok(updateBlock.includes('const inventoryItemsChanged = data.items !== undefined'))
  assert.ok(updateBlock.includes('if (oldPurchase && inventoryItemsChanged)'))
  assert.ok(updateBlock.includes('const parsePurchaseItems = (raw: unknown): any[] =>'))
  assert.ok(updateBlock.includes('rate: roundTo2(sanitize(item?.rate))'))
  assert.ok(updateBlock.includes('qty: roundTo2(sanitize(item?.qty))'))
  assert.ok(updateBlock.includes("const oldItems = parsePurchaseItems(oldPurchase.items)"))
  assert.ok(updateBlock.includes('const newItems = parsePurchaseItems(data.items)'))
})

test('purchase updates keep payment amount and status coherent', () => {
  const updateStart = purchases.indexOf("if (action === 'update')")
  const deleteStart = purchases.indexOf("if (action === 'delete')", updateStart)
  const updateBlock = purchases.slice(updateStart, deleteStart)
  assert.ok(updateBlock.includes("const requestedPaymentStatus = String(data.paymentStatus ?? oldPurchase.paymentStatus ?? 'UNPAID').trim().toUpperCase()"))
  assert.ok(updateBlock.includes("!['UNPAID', 'PENDING', 'PARTIAL', 'PAID'].includes(requestedPaymentStatus)"))
  assert.ok(updateBlock.includes("if (isCashPurchase || requestedPaymentStatus === 'PAID')"))
  assert.ok(updateBlock.includes('data.amountPaid = effectiveTotalAmount'))
  assert.ok(updateBlock.includes('effectiveAmountPaid < 0 || effectiveAmountPaid > effectiveTotalAmount'))
  assert.ok(updateBlock.includes("? 'UNPAID'"))
  assert.ok(updateBlock.includes(": 'PARTIAL')"))
})

test('purchase update reconciles creditor balances from actual outstanding amount', () => {
  const updateStart = purchases.indexOf("if (action === 'update')")
  const deleteStart = purchases.indexOf("if (action === 'delete')", updateStart)
  const updateBlock = purchases.slice(updateStart, deleteStart)
  assert.ok(updateBlock.includes('if (!oldIsCash) {'))
  assert.ok(updateBlock.includes('const oldDue = roundTo2(oldPurchase.totalAmount - (oldPurchase.amountPaid || 0))'))
  assert.ok(updateBlock.includes('if (!newIsCash) {'))
  assert.ok(updateBlock.includes('const newDue = roundTo2(purchase.totalAmount - (purchase.amountPaid || 0))'))
  assert.doesNotMatch(updateBlock, /oldPurchase\\.paymentStatus !== 'PAID'/)
  assert.doesNotMatch(updateBlock, /purchase\\.paymentStatus !== 'PAID'/)
})
