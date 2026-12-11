import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'


async function hasOnlyTenantIngredients(ingredients: unknown, tenantId: string): Promise<boolean> {
  if (ingredients === undefined || ingredients === null) return true
  if (!Array.isArray(ingredients)) return false
  const ids: string[] = []
  for (const ingredient of ingredients) {
    if (!ingredient || typeof ingredient !== 'object') return false
    const row = ingredient as { inventoryItemId?: unknown; quantity?: unknown }
    if (typeof row.inventoryItemId !== 'string' || !row.inventoryItemId.trim()) return false
    const quantity = Number(row.quantity)
    if (!Number.isFinite(quantity) || quantity <= 0) return false
    ids.push(row.inventoryItemId)
  }
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length === 0) return true
  const ownedItems = await db.inventoryItem.findMany({
    where: { id: { in: uniqueIds }, tenantId, isDeleted: false },
    select: { id: true },
  })
  return ownedItems.length === uniqueIds.length
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action } = body

    // -------------------------------------------------------
    // CREATE - New product with BOM ingredients
    // -------------------------------------------------------
    if (action === 'create') {
      const { tenantId, data } = body

      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      if (!data || typeof data !== 'object' || !await hasOnlyTenantIngredients(data.ingredients, access.tenantId)) {
        return NextResponse.json({ error: 'Every BOM ingredient must have a valid positive quantity and belong to the selected business.' }, { status: 422 })
      }
      const { name, description, sku, category, salePrice, gstRate, ingredients } = data

      // Create the Product record
      const product = await db.product.create({
        data: {
          name,
          description: description || null,
          sku: sku || null,
          category: category || null,
          salePrice: salePrice ?? 0,
          gstRate: gstRate ?? 0,
          tenantId,
        },
      })

      // Create all ProductIngredient records
      if (ingredients && ingredients.length > 0) {
        await db.productIngredient.createMany({
          data: ingredients.map(
            (ing: { inventoryItemId: string; quantity: number; unit?: string; notes?: string }) => ({
              productId: product.id,
              inventoryItemId: ing.inventoryItemId,
              quantity: ing.quantity,
              unit: ing.unit || 'PCS',
              notes: ing.notes || null,
            })
          ),
        })
      }

      // Auto-create an InventoryItem for this finished product
      const inventoryItem = await db.inventoryItem.create({
        data: {
          name,
          sku: sku || null,
          unit: 'PCS',
          category: category || null,
          itemType: 'FINISHED_PRODUCT',
          purchasePrice: 0, // cost is computed from BOM
          salePrice: salePrice ?? 0,
          currentStock: 0, // stock managed through production/conversion
          tenantId,
        },
      })

      // Return the full product with ingredients
      const result = await db.product.findUnique({
        where: { id: product.id },
        include: {
          ingredients: {
            include: {
              inventoryItem: {
                select: { name: true, currentStock: true, unit: true, purchasePrice: true },
              },
            },
          },
        },
      })

      return NextResponse.json({ product: result, inventoryItem })
    }

    // -------------------------------------------------------
    // UPDATE - Update product and its BOM
    // -------------------------------------------------------
    if (action === 'update') {
      // v6.30.0: FIX — same undefined-tenantId bug as parties route (TS2304).
      // tenantId was block-scoped to the create block; here it was undefined
      // → requireAuthAndTenant(req, undefined) → 400 on EVERY product update.
      const { tenantId, id, data } = body
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      if (!data || typeof data !== 'object' || (data.ingredients !== undefined && !await hasOnlyTenantIngredients(data.ingredients, access.tenantId))) {
        return NextResponse.json({ error: 'Every BOM ingredient must have a valid positive quantity and belong to the selected business.' }, { status: 422 })
      }
      const { name, description, sku, category, salePrice, gstRate, ingredients } = data

      // v6.30.3: SECURITY FIX — verify the product belongs to this tenant
      // before updating. Was: db.product.update({ where: { id } }) with no
      // tenant check → cross-tenant mutation hole.
      const owned = await db.product.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        select: { id: true },
      })
      if (!owned) {
        return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      }

      // Update the Product record
      const productUpdate = await db.product.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: {
          ...(name !== undefined && { name }),
          ...(description !== undefined && { description: description || null }),
          ...(sku !== undefined && { sku: sku || null }),
          ...(category !== undefined && { category: category || null }),
          ...(salePrice !== undefined && { salePrice }),
          ...(gstRate !== undefined && { gstRate }),
        },
      })
      if (productUpdate.count !== 1) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      const product = await db.product.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
      if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

      // If ingredients provided, delete old and recreate (simplest for SQLite)
      if (ingredients !== undefined) {
        await db.productIngredient.deleteMany({ where: { productId: id } })

        if (ingredients.length > 0) {
          await db.productIngredient.createMany({
            data: ingredients.map(
              (ing: { inventoryItemId: string; quantity: number; unit?: string; notes?: string }) => ({
                productId: id,
                inventoryItemId: ing.inventoryItemId,
                quantity: ing.quantity,
                unit: ing.unit || 'PCS',
                notes: ing.notes || null,
              })
            ),
          })
        }
      }

      // Update the linked InventoryItem (match by name + tenantId + FINISHED_PRODUCT)
      const existingInventory = await db.inventoryItem.findFirst({
        where: {
          tenantId: product.tenantId,
          itemType: 'FINISHED_PRODUCT',
          name: product.name,
        },
      })

      if (existingInventory) {
        await db.inventoryItem.updateMany({
          where: { id: existingInventory.id, tenantId: access.tenantId, isDeleted: false },
          data: {
            ...(name !== undefined && { name }),
            ...(sku !== undefined && { sku: sku || null }),
            ...(category !== undefined && { category: category || null }),
            ...(salePrice !== undefined && { salePrice }),
          },
        })
      }

      // Return the updated product with ingredients
      const result = await db.product.findUnique({
        where: { id },
        include: {
          ingredients: {
            include: {
              inventoryItem: {
                select: { name: true, currentStock: true, unit: true, purchasePrice: true },
              },
            },
          },
        },
      })

      return NextResponse.json({ product: result })
    }

    // -------------------------------------------------------
    // DELETE - Delete a product
    // -------------------------------------------------------
    if (action === 'delete') {
      // v6.30.0: FIX — same undefined-tenantId bug as parties route (TS2304).
      const { tenantId, id } = body
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Fetch product to get its linked InventoryItem (for cleanup)

      // Get product info before deleting (to find linked inventory item)
      // v6.30.3: SECURITY FIX — was findUnique({ where: { id } }) with no
      // tenant check → cross-tenant soft-delete hole. Now scopes by tenantId.
      const product = await db.product.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!product) {
        return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      }

      // Delete ProductIngredient records first (cascade should handle this, but explicit for safety)
      await db.productIngredient.deleteMany({ where: { productId: id } })

      // Soft-delete the Product
      await db.product.updateMany({ where: { id, tenantId: access.tenantId, isDeleted: false }, data: { isDeleted: true, deletedAt: new Date() } })

      // Do NOT delete the linked InventoryItem — keep it as-is
      // (it remains as FINISHED_PRODUCT type with its stock history)

      return NextResponse.json({ success: true })
    }

    // -------------------------------------------------------
    // LIST - List all products for a tenant with ingredients
    // -------------------------------------------------------
    if (action === 'list') {
      const { tenantId, search, category } = body

      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const where: Record<string, unknown> = { tenantId, isDeleted: false }

      if (search || category) {
        if (search) {
          // Search by name or sku
          where.OR = [
            { name: { contains: search } },
            { sku: { contains: search } },
          ]
        }
        if (category) {
          if (search) {
            // Both search and category: OR for search, AND category
            delete where.OR
            where.AND = [
              {
                OR: [
                  { name: { contains: search } },
                  { sku: { contains: search } },
                ],
              },
              { category },
            ]
          } else {
            where.category = category
          }
        }
      }

      const products = await db.product.findMany({
        where,
        include: {
          ingredients: {
            include: {
              inventoryItem: {
                select: { name: true, currentStock: true, unit: true, purchasePrice: true },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      })

      return NextResponse.json({ products })
    }

    // -------------------------------------------------------
    // PRODUCE - Convert raw materials into finished product
    // -------------------------------------------------------
    if (action === 'produce') {
      const { tenantId, productId } = body
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const productionQuantity = Number(body.quantity)
      if (!productId || !Number.isFinite(productionQuantity) || productionQuantity <= 0) {
        return NextResponse.json(
          { error: 'productId and a finite positive quantity are required' },
          { status: 400 }
        )
      }

      try {
        const production = await db.$transaction(async (tx) => {
          const product = await tx.product.findFirst({
            where: { id: productId, tenantId: access.tenantId, isDeleted: false },
            include: {
              ingredients: {
                include: { inventoryItem: true },
              },
            },
          })

          if (!product) throw new Error('PRODUCTION_PRODUCT_NOT_FOUND')
          if (product.ingredients.length === 0) throw new Error('PRODUCTION_BOM_EMPTY')

          const invalidIngredient = product.ingredients.find(
            ingredient =>
              ingredient.inventoryItem.tenantId !== access.tenantId ||
              ingredient.inventoryItem.isDeleted
          )
          if (invalidIngredient) throw new Error('PRODUCTION_BOM_INVALID_INVENTORY')

          const shortages: { name: string; required: number; available: number; shortBy: number }[] = []
          for (const ingredient of product.ingredients) {
            const requiredQty = productionQuantity * ingredient.quantity
            if (!Number.isFinite(requiredQty) || requiredQty <= 0) {
              throw new Error('PRODUCTION_BOM_INVALID_QUANTITY')
            }
            if (ingredient.inventoryItem.currentStock < requiredQty) {
              shortages.push({
                name: ingredient.inventoryItem.name,
                required: requiredQty,
                available: ingredient.inventoryItem.currentStock,
                shortBy: requiredQty - ingredient.inventoryItem.currentStock,
              })
            }
          }
          if (shortages.length > 0) {
            return { shortages } as const
          }

          const finishedItem = await tx.inventoryItem.findFirst({
            where: {
              tenantId: access.tenantId,
              itemType: 'FINISHED_PRODUCT',
              name: product.name,
              isDeleted: false,
            },
          })
          if (!finishedItem) throw new Error('PRODUCTION_FINISHED_ITEM_MISSING')

          // Every raw-material deduction and finished-stock increment belongs
          // to this transaction. Conditional updates prevent negative stock;
          // Serializable isolation rejects overlapping production snapshots.
          for (const ingredient of product.ingredients) {
            const deductQty = productionQuantity * ingredient.quantity
            const changed = await tx.inventoryItem.updateMany({
              where: {
                id: ingredient.inventoryItemId,
                tenantId: access.tenantId,
                isDeleted: false,
                currentStock: { gte: deductQty },
              },
              data: { currentStock: { decrement: deductQty }, version: { increment: 1 } },
            })
            if (changed.count !== 1) throw new Error('PRODUCTION_STOCK_CONFLICT')

            const updatedRaw = await tx.inventoryItem.findFirst({
              where: {
                id: ingredient.inventoryItemId,
                tenantId: access.tenantId,
                isDeleted: false,
              },
              select: { id: true, currentStock: true, purchasePrice: true },
            })
            if (!updatedRaw) throw new Error('PRODUCTION_STOCK_CONFLICT')
            const valueChanged = await tx.inventoryItem.updateMany({
              where: {
                id: updatedRaw.id,
                tenantId: access.tenantId,
                isDeleted: false,
                currentStock: updatedRaw.currentStock,
              },
              data: {
                value: Math.round(updatedRaw.currentStock * updatedRaw.purchasePrice * 100) / 100,
              },
            })
            if (valueChanged.count !== 1) throw new Error('PRODUCTION_STOCK_CONFLICT')
          }

          const finishedStock = await tx.inventoryItem.updateMany({
            where: {
              id: finishedItem.id,
              tenantId: access.tenantId,
              isDeleted: false,
              currentStock: finishedItem.currentStock,
            },
            data: {
              currentStock: { increment: productionQuantity },
              version: { increment: 1 },
              value: Math.round((finishedItem.currentStock + productionQuantity) * finishedItem.purchasePrice * 100) / 100,
            },
          })
          if (finishedStock.count !== 1) throw new Error('PRODUCTION_STOCK_CONFLICT')

          return {
            shortages: [],
            finishedProductStock: finishedItem.currentStock + productionQuantity,
            productName: product.name,
          } as const
        }, { isolationLevel: 'Serializable' })

        if (production.shortages.length > 0) {
          return NextResponse.json(
            { error: 'Insufficient raw material stock', shortages: production.shortages },
            { status: 409 }
          )
        }

        return NextResponse.json({
          success: true,
          produced: productionQuantity,
          finishedProductStock: production.finishedProductStock,
          message: `Successfully produced ${productionQuantity} unit(s) of ${production.productName}`,
        })
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'PRODUCTION_PRODUCT_NOT_FOUND') {
          return NextResponse.json({ error: 'Product not found' }, { status: 404 })
        }
        if (code === 'PRODUCTION_BOM_EMPTY') {
          return NextResponse.json({ error: 'This product has no BOM ingredients to produce' }, { status: 400 })
        }
        if (code === 'PRODUCTION_BOM_INVALID_INVENTORY') {
          return NextResponse.json({ error: 'Product BOM contains invalid inventory references' }, { status: 400 })
        }
        if (code === 'PRODUCTION_BOM_INVALID_QUANTITY') {
          return NextResponse.json({ error: 'Product BOM contains an invalid ingredient quantity' }, { status: 400 })
        }
        if (code === 'PRODUCTION_FINISHED_ITEM_MISSING') {
          return NextResponse.json({ error: 'Finished-product inventory item is missing. Create or repair it before production.' }, { status: 409 })
        }
        if (code === 'PRODUCTION_STOCK_CONFLICT' || code.includes('P2034')) {
          return NextResponse.json({ error: 'Inventory changed during production. No stock was changed; please retry.' }, { status: 409 })
        }
        throw error
      }
    }

    // -------------------------------------------------------
    // GET-COST - Calculate cost of producing one unit
    // -------------------------------------------------------
    if (action === 'get-cost') {
      const { tenantId, productId } = body
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const product = await db.product.findFirst({
        where: { id: productId, tenantId: access.tenantId, isDeleted: false },
        include: {
          ingredients: {
            include: {
              inventoryItem: {
                select: { name: true, purchasePrice: true, unit: true, currentStock: true, tenantId: true, isDeleted: true },
              },
            },
          },
        },
      })

      if (!product || product.isDeleted) {
        return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      }

      // Guard legacy/corrupt BOM links too; never disclose another tenant's item cost.
      if (product.ingredients.some(ing => ing.inventoryItem.tenantId !== access.tenantId || ing.inventoryItem.isDeleted)) {
        return NextResponse.json({ error: 'Product BOM contains invalid inventory references. Review the ingredients before calculating cost.' }, { status: 409 })
      }

      let totalCost = 0
      const ingredientCosts = product.ingredients.map((ing) => {
        const lineCost = ing.quantity * ing.inventoryItem.purchasePrice
        totalCost += lineCost
        return {
          name: ing.inventoryItem.name,
          quantity: ing.quantity,
          unit: ing.unit,
          purchasePrice: ing.inventoryItem.purchasePrice,
          lineCost,
        }
      })

      return NextResponse.json({
        cost: totalCost,
        ingredients: ingredientCosts,
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Products error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
