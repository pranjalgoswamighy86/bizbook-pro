import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { roundTo2 } from '@/lib/gst-utils'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { postInventoryOpeningStockJE } from '@/lib/inventory-opening-stock-accounting'
import { assertJEBalance } from '@/lib/je-balance'

const INVENTORY_NON_NEGATIVE_FIELDS = ['purchasePrice', 'salePrice', 'mrp', 'openingStock', 'currentStock', 'minStock', 'gstRate', 'value'] as const

function validateInventoryNumbers(input: Record<string, unknown>, fields: readonly string[]): string | null {
  for (const field of fields) {
    if (input[field] === undefined) continue
    if ((typeof input[field] !== 'number' && typeof input[field] !== 'string') || (typeof input[field] === 'string' && input[field].trim() === '')) return `${field} must be a finite, non-negative number.`
    const value = Number(input[field])
    if (!Number.isFinite(value) || value < 0) return `${field} must be a finite, non-negative number.`
    if (field === 'gstRate' && value > 100) return 'gstRate must be between 0 and 100.'
  }
  return null
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body

    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // v4.90: Whitelist allowed fields to prevent Prisma errors
      const rawData = body.data
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'Inventory item data is required.' }, { status: 400 })
      const data: Record<string, unknown> = { tenantId: access.tenantId }
      const numericError = validateInventoryNumbers(rawData, INVENTORY_NON_NEGATIVE_FIELDS)
      if (numericError) return NextResponse.json({ error: numericError }, { status: 400 })
      if (typeof rawData.name !== 'string' || !rawData.name.trim()) return NextResponse.json({ error: 'Item name is required.' }, { status: 400 })
      const allowedFields = ['name', 'sku', 'barcode', 'hsnCode', 'unit', 'category', 'brand', 'itemType', 'purchasePrice', 'salePrice', 'mrp', 'openingStock', 'currentStock', 'minStock', 'gstRate']
      for (const field of allowedFields) {
        if (rawData[field] !== undefined) {
          if (['purchasePrice', 'salePrice', 'mrp', 'openingStock', 'currentStock', 'minStock', 'gstRate'].includes(field)) {
            data[field] = Number(rawData[field]) || 0
          } else {
            data[field] = field === 'name' ? String(rawData[field]).trim() : rawData[field]
          }
        }
      }
      // A newly created item's opening quantity is its initial on-hand quantity.
      // If one field is omitted by an older client, mirror the supplied value;
      // reject contradictory values rather than creating an impossible opening state.
      const hasOpeningStock = rawData.openingStock !== undefined
      const hasCurrentStock = rawData.currentStock !== undefined
      const openingStock = hasOpeningStock ? Number(rawData.openingStock) : (hasCurrentStock ? Number(rawData.currentStock) : 0)
      const currentStock = hasCurrentStock ? Number(rawData.currentStock) : openingStock
      if (Math.abs(openingStock - currentStock) > 0.000001) {
        return NextResponse.json({
          error: 'Opening Stock and initial Current Stock must match. Use Stock In / Stock Out after creating the item to record subsequent movements.',
          code: 'INVENTORY_OPENING_STOCK_MISMATCH',
        }, { status: 400 })
      }
      data.openingStock = openingStock
      data.currentStock = currentStock
      data.value = roundTo2(currentStock * (Number(data.purchasePrice) || 0))

      // Keep the case-insensitive duplicate check and insert in one Serializable
      // transaction. The previous read-then-create sequence allowed two concurrent
      // requests to both pass the check and create duplicate master items.
      const itemName = String(data.name || '').trim()
      try {
        const item = await db.$transaction(async (tx) => {
          const existingItems = await tx.inventoryItem.findMany({
            where: { tenantId: access.tenantId, isDeleted: false },
            select: { id: true, name: true },
          })
          const duplicate = existingItems.find(i => i.name.trim().toLowerCase() === itemName.toLowerCase())
          if (duplicate) {
            const error = new Error('DUPLICATE_ITEM')
            Object.assign(error, { existingItemId: duplicate.id, existingItemName: duplicate.name })
            throw error
          }
          const item = await tx.inventoryItem.create({ data: data as any })
          // Keep the opening inventory asset and its equity offset atomic with
          // the new item. This manual-create path is distinct from quantity-only
          // opening-stock imports, which intentionally do not post a GL entry.
          await postInventoryOpeningStockJE(tx, access.tenantId, access.userId, {
            id: item.id,
            name: item.name,
            openingStock: item.openingStock,
            purchasePrice: item.purchasePrice,
          })
          return item
        }, { isolationLevel: 'Serializable' })
        return NextResponse.json({ item })
      } catch (error: unknown) {
        if (error instanceof Error && error.message === 'DUPLICATE_ITEM') {
          const details = error as Error & { existingItemId?: string; existingItemName?: string }
          return NextResponse.json({
            error: `Duplicate item: "${itemName}" already exists in inventory (ID: ${details.existingItemId}). Master inventory allows only one entry per item. Use "Update" to modify the existing item, or "Adjust Stock" to change its quantity.`,
            code: 'DUPLICATE_ITEM',
            existingItemId: details.existingItemId,
            existingItemName: details.existingItemName,
          }, { status: 409 })
        }
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code === 'P2034') {
          return NextResponse.json({ error: 'Inventory item was created concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
    }

    if (action === 'update') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id, data: rawData } = body
      if (!id || !rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return NextResponse.json({ error: 'A valid item ID and update data are required.' }, { status: 400 })
      // Stock balances are controlled by purchase/sales/production and the audited adjust-stock action.
      // Do not allow a general item edit to rewrite opening/current quantities or valuation.
      const protectedStockFields = ['openingStock', 'currentStock', 'value'] as const
      const attemptedStockEdits = protectedStockFields.filter((field) => Object.prototype.hasOwnProperty.call(rawData, field))
      if (attemptedStockEdits.length > 0) {
        return NextResponse.json({
          error: 'Opening and current stock cannot be edited here. Use the audited Stock In / Stock Out action to change quantities.',
          code: 'STOCK_CHANGE_REQUIRES_ADJUSTMENT',
          fields: attemptedStockEdits,
        }, { status: 422 })
      }
      const numericError = validateInventoryNumbers(rawData, INVENTORY_NON_NEGATIVE_FIELDS.filter((field) => !protectedStockFields.includes(field as typeof protectedStockFields[number])))
      if (numericError) return NextResponse.json({ error: numericError }, { status: 400 })
      if (rawData.name !== undefined && (typeof rawData.name !== 'string' || !rawData.name.trim())) return NextResponse.json({ error: 'Item name cannot be empty.' }, { status: 400 })
      // v6.30.3: SECURITY FIX — verify the inventory item belongs to this
      // tenant before updating. Was: db.inventoryItem.update({ where: { id } })
      // with no tenant check → cross-tenant mutation hole. The findUnique
      // below already exists for stock/price recalc, but it didn't check
      // tenantId; now it's a findFirst with tenantId + isDeleted.
      const existing = await db.inventoryItem.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!existing) {
        return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
      }
      // v4.90: Whitelist allowed fields to prevent Prisma errors from unknown fields
      const data: Record<string, unknown> = {}
      const allowedFields = ['name', 'sku', 'barcode', 'hsnCode', 'unit', 'category', 'brand', 'itemType', 'purchasePrice', 'salePrice', 'mrp', 'minStock', 'gstRate']
      for (const field of allowedFields) {
        if (rawData[field] !== undefined) {
          if (field === 'purchasePrice' || field === 'salePrice' || field === 'mrp' || field === 'openingStock' || field === 'currentStock' || field === 'minStock' || field === 'gstRate' || field === 'value') {
            data[field] = Number(rawData[field]) || 0
          } else {
            data[field] = field === 'name' ? String(rawData[field]).trim() : rawData[field]
          }
        }
      }
      if (data.currentStock !== undefined && Number(data.currentStock) < 0) {
        return NextResponse.json({ error: 'Stock cannot be negative. Use a valid stock adjustment instead.' }, { status: 400 })
      }
      if (data.purchasePrice !== undefined) {
        // Reprice the existing on-hand balance without permitting a stock edit.
        data.value = existing.currentStock * Number(data.purchasePrice)
      }
      // Guard the read/modify/write valuation snapshot. Sales, purchases, and
      // stock adjustments can change currentStock or purchasePrice after the
      // initial read; reject stale edits instead of overwriting newer balances.
      const changed = await db.inventoryItem.updateMany({
        where: {
          id,
          tenantId: access.tenantId,
          isDeleted: false,
          version: existing.version,
          currentStock: existing.currentStock,
          purchasePrice: existing.purchasePrice,
        },
        data: { ...data, version: { increment: 1 } } as any,
      })
      if (changed.count !== 1) return NextResponse.json({ error: 'Inventory item changed or is no longer available. Refresh and retry.' }, { status: 409 })
      const item = await db.inventoryItem.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
      if (!item) return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
      return NextResponse.json({ item })
    }

    if (action === 'delete') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) {
        return NextResponse.json({ error: 'A valid inventory item ID is required.' }, { status: 400 })
      }

      // Archive is a business-state transition, not a plain soft-delete. Keep it
      // tenant-scoped and atomic with stock/dependency checks so a concurrent
      // receipt, adjustment, or BOM edit cannot leave an active reference orphaned.
      try {
        const archived = await db.$transaction(async (tx) => {
          const existing = await tx.inventoryItem.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
            select: { id: true, name: true, currentStock: true, version: true },
          })
          if (!existing) throw new Error('INVENTORY_ITEM_NOT_FOUND')

          if (existing.currentStock !== 0) {
            throw new Error('INVENTORY_ITEM_HAS_STOCK')
          }

          const [activeBatch, activeBom] = await Promise.all([
            tx.batch.findFirst({
              where: { inventoryItemId: id, tenantId: access.tenantId, isActive: true, quantity: { gt: 0 } },
              select: { id: true },
            }),
            tx.productIngredient.findFirst({
              where: {
                inventoryItemId: id,
                product: { tenantId: access.tenantId, isDeleted: false, isActive: true },
              },
              select: { id: true },
            }),
          ])

          if (activeBatch) throw new Error('INVENTORY_ITEM_HAS_ACTIVE_BATCH')
          if (activeBom) throw new Error('INVENTORY_ITEM_USED_IN_ACTIVE_BOM')

          const changed = await tx.inventoryItem.updateMany({
            where: {
              id,
              tenantId: access.tenantId,
              isDeleted: false,
              currentStock: 0,
              version: existing.version,
            },
            data: { isDeleted: true, deletedAt: new Date(), version: { increment: 1 } },
          })
          if (changed.count !== 1) throw new Error('INVENTORY_ITEM_ARCHIVE_CONFLICT')

          await tx.auditLog.create({
            data: {
              tenantId: access.tenantId,
              userId: access.userId,
              userName: access.user.name,
              action: 'DELETE',
              entityType: 'InventoryItem',
              entityId: existing.id,
              entityName: existing.name,
              changes: JSON.stringify({ action: 'archive', currentStock: 0 }),
            },
          })
          return { id: existing.id, name: existing.name }
        }, { isolationLevel: 'Serializable' })

        return NextResponse.json({ success: true, item: archived })
      } catch (error: unknown) {
        const code = error instanceof Error ? error.message : ''
        const prismaCode = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code === 'INVENTORY_ITEM_NOT_FOUND') return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
        if (code === 'INVENTORY_ITEM_HAS_STOCK') {
          return NextResponse.json({ error: 'This item still has on-hand stock. Use a stock adjustment or process the related transaction before archiving.', code }, { status: 409 })
        }
        if (code === 'INVENTORY_ITEM_HAS_ACTIVE_BATCH') {
          return NextResponse.json({ error: 'This item has quantity in an active batch. Resolve the batch quantity before archiving.', code }, { status: 409 })
        }
        if (code === 'INVENTORY_ITEM_USED_IN_ACTIVE_BOM') {
          return NextResponse.json({ error: 'This item is used by an active product recipe. Remove it from the recipe before archiving.', code }, { status: 409 })
        }
        if (code === 'INVENTORY_ITEM_ARCHIVE_CONFLICT' || prismaCode === 'P2034' || code.includes('P2034')) {
          return NextResponse.json({ error: 'Inventory changed while the item was being archived. Refresh and retry.', code: 'INVENTORY_ITEM_ARCHIVE_CONFLICT' }, { status: 409 })
        }
        throw error
      }
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { search, category, lowStock } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId, isDeleted: false }
      if (search) {
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { sku: { contains: search, mode: 'insensitive' } },
          { hsnCode: { contains: search, mode: 'insensitive' } },
          { barcode: { contains: search, mode: 'insensitive' } },
          { brand: { contains: search, mode: 'insensitive' } },
          { category: { contains: search, mode: 'insensitive' } },
        ]
      }
      if (category) where.category = category
      // Match the same threshold used by the inventory table: currentStock <= minStock.
      // Prisma field references keep this comparison in PostgreSQL without loading every row.

      // Validate pagination before passing values to Prisma.
      const rawPage = body.page === undefined ? 1 : Number(body.page)
      const rawLimit = body.limit === undefined ? 10000 : Number(body.limit)
      if (!Number.isSafeInteger(rawPage) || rawPage < 1 || !Number.isSafeInteger(rawLimit) || rawLimit < 1) {
        return NextResponse.json({ error: 'Page and limit must be positive whole numbers.' }, { status: 400 })
      }
      const page = rawPage
      const limit = Math.min(rawLimit, 10000)
      const skip = (page - 1) * limit
      if (!Number.isSafeInteger(skip)) return NextResponse.json({ error: 'Requested inventory page is out of range.' }, { status: 400 })
      const items = await db.inventoryItem.findMany({ where, orderBy: { name: 'asc' }, take: limit, skip })
      // Inventory valuation is a report total, not a page subtotal.
      const [valueAggregate, totalItems, lowStockItems] = await Promise.all([
        db.inventoryItem.aggregate({ where, _sum: { value: true } }),
        db.inventoryItem.count({ where }),
        db.inventoryItem.count({
          where: {
            ...where,
            currentStock: { lte: db.inventoryItem.fields.minStock },
          },
        }),
      ])
      const totalValue = valueAggregate._sum.value || 0
      return NextResponse.json({ items, totalValue, totalItems, lowStockItems, page, limit, hasMore: skip + items.length < totalItems })
    }

    if (action === 'adjust-stock') {
      // Authenticated, tenant-scoped, atomic stock adjustment.
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, quantity: rawQuantity, type, offsetAccountId, reason } = body
      const quantity = Number(rawQuantity)
      if (!id || !Number.isFinite(quantity) || quantity <= 0 || !type) {
        return NextResponse.json({ error: 'id, positive quantity, and type (in/out) are required' }, { status: 400 })
      }
      if (type !== 'in' && type !== 'out') {
        return NextResponse.json({ error: "type must be 'in' or 'out'" }, { status: 400 })
      }
      if (typeof offsetAccountId !== 'string' || !offsetAccountId.trim() || typeof reason !== 'string' || !reason.trim()) {
        return NextResponse.json({ error: 'Select a ledger account and enter an adjustment reason before posting.' }, { status: 400 })
      }

      // Serializable transactions plus conditional stock predicates prevent lost
      // updates and stock-out races from pushing inventory below zero.
      let result: { item: any; oldStock: number } | { insufficient: true; currentStock: number } | { notFound: true }
      try {
        result = await db.$transaction(async (tx) => {
          const item = await tx.inventoryItem.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!item) return { notFound: true as const }

          const expectedOffsetType = type === 'in' ? 'Revenue' : 'Expense'
          const offsetAccount = await tx.account.findFirst({
            where: { id: offsetAccountId, tenantId: access.tenantId, isActive: true, type: expectedOffsetType },
            select: { id: true, name: true, type: true },
          })
          if (!offsetAccount) throw new Error('INVENTORY_ADJUSTMENT_ACCOUNT_INVALID')
          const inventoryAccount = await tx.account.findFirst({
            where: { tenantId: access.tenantId, accountCode: '10400' },
            select: { id: true, type: true, isActive: true },
          })
          if (inventoryAccount && (inventoryAccount.type !== 'Asset' || !inventoryAccount.isActive)) {
            throw new Error('INVENTORY_ADJUSTMENT_INVENTORY_ACCOUNT_INVALID')
          }
          const resolvedInventoryAccount = inventoryAccount || await tx.account.create({
            data: { tenantId: access.tenantId, accountCode: '10400', name: 'Inventory', type: 'Asset', isActive: true },
            select: { id: true, type: true, isActive: true },
          })

          const predicate = type === 'out' ? { currentStock: { gte: quantity } } : {}
          const updatedCount = await tx.inventoryItem.updateMany({
            where: { id, tenantId: access.tenantId, isDeleted: false, ...predicate },
            data: { currentStock: type === 'in' ? { increment: quantity } : { decrement: quantity }, version: { increment: 1 } },
          })
          if (updatedCount.count !== 1) {
            if (type === 'out') return { insufficient: true as const, currentStock: item.currentStock }
            return { notFound: true as const }
          }

          const updatedStock = await tx.inventoryItem.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!updatedStock) return { notFound: true as const }

          const itemValue = roundTo2(updatedStock.currentStock * updatedStock.purchasePrice)
          const itemWithValue = await tx.inventoryItem.update({
            where: { id: updatedStock.id },
            data: { value: itemValue },
          })

          const adjustmentValue = roundTo2(quantity * item.purchasePrice)
          if (adjustmentValue > 0) {
            const journalLines = type === 'in'
              ? [
                  { accountId: resolvedInventoryAccount.id, debit: adjustmentValue, credit: 0, description: `Inventory gain: ${item.name}` },
                  { accountId: offsetAccount.id, debit: 0, credit: adjustmentValue, description: `Stock adjustment gain: ${reason.trim()}` },
                ]
              : [
                  { accountId: offsetAccount.id, debit: adjustmentValue, credit: 0, description: `Inventory write-off: ${reason.trim()}` },
                  { accountId: resolvedInventoryAccount.id, debit: 0, credit: adjustmentValue, description: `Inventory reduction: ${item.name}` },
                ]
            assertJEBalance(journalLines, `Inventory adjustment ${item.id}`)
            await tx.journalEntry.create({
              data: {
                entryDate: new Date(),
                reference: `STK-${item.id.slice(0, 8)}-${Date.now()}`,
                description: `Stock ${type === 'in' ? 'increase' : 'decrease'}: ${item.name} — ${reason.trim()}`,
                sourceType: 'INVENTORY_ADJUSTMENT',
                sourceId: item.id,
                isPosted: true,
                tenantId: access.tenantId,
                createdBy: access.userId,
                lines: { create: journalLines },
              },
            })
          }

          await tx.auditLog.create({
            data: {
              tenantId: access.tenantId,
              userId: access.userId,
              userName: access.user.name,
              action: 'UPDATE',
              entityType: 'InventoryItem',
              entityId: id,
              entityName: item.name,
              changes: JSON.stringify({
                action: 'adjust-stock',
                type,
                quantity,
                oldStock: item.currentStock,
                newStock: updatedStock.currentStock,
                reason: reason.trim(),
                offsetAccountId: offsetAccount.id,
                offsetAccountName: offsetAccount.name,
                adjustmentValue,
              }),
            },
          })

          return { item: itemWithValue, oldStock: item.currentStock }
        }, { isolationLevel: 'Serializable' })
      } catch (error: unknown) {
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code === 'P2034') {
          return NextResponse.json({ error: 'Stock changed concurrently. Refresh inventory and retry.' }, { status: 409 })
        }
        if (error instanceof Error && error.message === 'INVENTORY_ADJUSTMENT_ACCOUNT_INVALID') {
          return NextResponse.json({ error: `Choose an active ${type === 'in' ? 'income' : 'expense'} ledger account belonging to this business.` }, { status: 400 })
        }
        if (error instanceof Error && error.message === 'INVENTORY_ADJUSTMENT_INVENTORY_ACCOUNT_INVALID') {
          return NextResponse.json({ error: 'The Inventory ledger account is inactive or has an incompatible account type. Correct the chart of accounts before adjusting stock.' }, { status: 409 })
        }
        throw error
      }

      if ('notFound' in result) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
      if ('insufficient' in result) {
        return NextResponse.json({
          error: `Insufficient stock. Current: ${result.currentStock}, attempted to remove: ${quantity}.`,
        }, { status: 409 })
      }
      return NextResponse.json({ item: result.item })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Inventory error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
