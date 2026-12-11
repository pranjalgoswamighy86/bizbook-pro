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

test('sale update resolves only the sold inventory item within the active tenant', () => {
  assert.ok(block.includes("where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false }"))
  assert.ok(!block.includes('tx.product.findFirst'))
  assert.ok(!block.includes('ingredient.inventoryItemId'))
  assert.ok(!block.includes('SALE_BOM_INVENTORY_MISSING'))
})

test('sale update restores old sold-item stock using tenant-scoped atomic increments', () => {
  assert.ok(block.includes('data: { currentStock: { increment: restoreQty }, version: { increment: 1 } }'))
  assert.ok(block.includes('where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false }'))
  assert.ok(block.includes('if (restored.count !== 1)'))
})

test('sale update deducts replacement sold-item stock using conditional atomic decrements', () => {
  assert.ok(block.includes('currentStock: { gte: consumeQty }'))
  assert.ok(block.includes('data: { currentStock: { decrement: consumeQty }, version: { increment: 1 } }'))
  assert.ok(block.includes('if (consumed.count !== 1)'))
  assert.ok(block.includes('if (!consumedItem)'))
})

test('sale update never mutates BOM raw materials when editing a finished-goods sale', () => {
  assert.ok(!block.includes('tx.product.findFirst'))
  assert.ok(!block.includes('ingredient.inventoryItemId'))
  assert.ok(!block.includes('rawItem'))
  assert.ok(!block.includes('consumedRaw'))
})

test('sale update uses the same gross subtotal as sale creation for non-GST discounts', () => {
  assert.ok(block.includes(`const grossSubtotalUpd = sale.subtotal && sale.subtotal > 0
            ? sale.subtotal
            : (sale.gstAmount || 0) > 0
              ? roundTo2(sale.totalAmount - (sale.gstAmount || 0))
              : sale.totalAmount`))
  assert.ok(!block.includes(`const grossSubtotalUpd = (sale.gstAmount || 0) > 0`))

  // Non-GST example: gross subtotal ₹100, 10% discount, net invoice ₹90.
  // Dr Cash/AR ₹90 + Dr Discount Allowed ₹10 = Cr Sales ₹100.
  const grossSubtotal = 100
  const discount = grossSubtotal * 10 / 100
  const invoiceTotal = 90
  assert.equal(invoiceTotal + discount, grossSubtotal)
})
