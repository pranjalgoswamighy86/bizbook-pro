import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/sales/route.ts', 'utf8')
const start = source.indexOf("if (action === 'update')")
const end = source.indexOf("if (action === 'delete')", start)
const block = source.slice(start, end)
const catchBlock = source.slice(source.lastIndexOf('} catch (error: any)'))

test('sale update reloads the authoritative sale inside a serializable transaction', () => {
  assert.ok(block.includes("tx.sale.findFirst({\n          where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("}, { isolationLevel: 'Serializable' })"))
})

test('sale update scopes the write by tenant and soft-delete state', () => {
  assert.ok(block.includes("tx.sale.updateMany({\n          where: { id, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(block.includes("if (updateResult.count !== 1) throw new Error('SALE_NOT_FOUND')"))
})

test('sale update never resolves BOM inventory by globally unique ID alone', () => {
  assert.ok(!block.includes('findUnique({ where: { id: ingredient.inventoryItemId } })'))
  assert.equal((block.match(/id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false/g) || []).length, 2)
  // Two missing-reference guards plus the post-update disappearance guard.
  assert.equal((block.match(/SALE_BOM_INVENTORY_MISSING/g) || []).length, 3)
  assert.ok(block.includes('disappeared during sale update'))
})

test('sale update blocks missing inventory references instead of silently skipping stock changes', () => {
  assert.ok(block.includes('SALE_INVENTORY_MISSING: Cannot reverse stock'))
  assert.ok(block.includes('Inventory item " ${item.name}" is not registered in this tenant') || block.includes('Inventory item "${item.name}" is not registered in this tenant'))
  assert.ok(catchBlock.includes('SALE_INVENTORY_INTEGRITY_CONFLICT'))
})

test('sale update uses persisted replacement items and balances receivables from the updated sale', () => {
  assert.ok(block.includes("const newItems = JSON.parse(sale.items || '[]')"))
  assert.ok(block.includes('const newDue = roundTo2(sale.totalAmount - (sale.amountReceived || 0))'))
})

test('sale update maps serialization conflicts to HTTP 409', () => {
  assert.ok(catchBlock.includes("code === 'P2034'"))
  assert.ok(catchBlock.includes('SALE_STOCK_CONCURRENCY_CONFLICT'))
})

test('sale update projects only explicitly editable fields before Prisma writes', () => {
  assert.ok(block.includes('const editableSaleFields = new Set(['))
  assert.ok(block.includes('Object.entries(requestData).filter(([key]) => editableSaleFields.has(key))'))
  assert.ok(block.includes("if (typeof id !== 'string'"))
  assert.ok(block.includes('const data: Record<string, any> = Object.fromEntries('))
  assert.ok(!block.includes('data: requestData }))'))
  for (const protectedField of ['tenantId', 'createdBy', 'isDeleted', 'deletedAt', 'einvoiceIrn', 'ewayBillNo', 'invoiceStatus', 'version']) {
    assert.ok(!block.includes(`'${protectedField}',`), `protected field ${protectedField} must not be editable`)
  }
})

test('sale update reverses and reapplies Party balances with atomic tenant-scoped writes', () => {
  assert.ok(block.includes('const oldPartyDue = roundTo2(oldSale.totalAmount - (oldSale.amountReceived || oldSale.amountPaid || 0))'))
  assert.ok(block.includes('data: { currentBalance: { decrement: oldPartyDue } }'))
  assert.ok(block.includes('data: { currentBalance: { increment: newDue } }'))
  assert.ok(block.includes('SALES_LEDGER_CONFLICT'))
  assert.ok(block.includes('tenantId: access.tenantId, isDeleted: false'))
})

test('sale update persists a coherent payment status and received amount', () => {
  assert.ok(block.includes('const effectiveTotalAmount = roundTo2(sanitize(data.totalAmount ?? oldSale.totalAmount))'))
  assert.ok(block.includes("normalizedPaymentStatus === 'RECEIVED'"))
  assert.ok(catchBlock.includes("error?.message === 'SALE_INVALID_RECEIVED_AMOUNT'"))
})

test('sale update rejects malformed, blank, non-finite and negative monetary fields', () => {
  assert.ok(block.includes('const numericSaleFields = ['))
  assert.ok(block.includes("rawValue === null || (typeof rawValue === 'string' && rawValue.trim() === '')"))
  assert.ok(block.includes('!Number.isFinite(parsed) || parsed < 0'))
  assert.ok(block.includes("field === 'discountPercent' && parsed > 100"))
  assert.ok(block.includes("code: 'SALE_INVALID_NUMBER'"))
})

test('sale update validates replacement item shape, name, finite positive quantity and numeric fields', () => {
  assert.ok(block.includes("parsedItems = typeof data.items === 'string' ? JSON.parse(data.items) : data.items"))
  assert.ok(block.includes("if (!Array.isArray(parsedItems))"))
  assert.ok(block.includes("typeof item.name !== 'string' || !item.name.trim()"))
  assert.ok(block.includes('!Number.isFinite(quantity) || quantity <= 0'))
  assert.ok(block.includes("for (const field of ['rate', 'discount', 'amount', 'total'] as const)"))
  assert.ok(block.includes("if (Array.isArray(data.items)) data.items = JSON.stringify(data.items)"))
})

test('sale update restores old stock using tenant-scoped atomic increments', () => {
  assert.ok(block.includes('data: { currentStock: { increment: restoreQty } }'))
  assert.ok(block.includes('where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false }'))
})

test('sale update deducts replacement stock using conditional atomic decrements', () => {
  assert.ok(block.includes('currentStock: { gte: consumeQty }'))
  assert.ok(block.includes('data: { currentStock: { decrement: consumeQty } }'))
  assert.ok(block.includes('if (consumed.count !== 1)'))
  assert.ok(block.includes('if (!consumedRaw)'))
  assert.ok(block.includes('if (!consumedItem)'))
})

test('sale update uses only active tenant products when resolving BOMs', () => {
  assert.ok(block.includes('where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false }'))
})
