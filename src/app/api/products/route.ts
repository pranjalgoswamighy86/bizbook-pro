import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { calculateProductionValuation } from '@/lib/production-valuation'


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
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action } = body

    // -------------------------------------------------------
    // CREATE - New product with BOM ingredients
    // -------------------------------------------------------
    if (action === 'create') {
      const { tenantId, data } = body
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      if (!data || typeof data !== 'object' || !await hasOnlyTenantIngredients(data.ingredients, access.tenantId)) {
        return NextResponse.json({ error: 'Every BOM ingredient must have a valid positive quantity and belong to the selected business.' }, { status: 422 })
      }
      const { name, description, sku, category, salePrice, gstRate, ingredients } = data

      // Product, BOM and linked finished-goods inventory are one atomic unit.
      const created = await db.$transaction(async (tx) => {
        const product = await tx.product.create({
          data: {
            name,
            description: description || null,
            sku: sku || null,
            category: category || null,
            salePrice: salePrice ?? 0,
            gstRate: gstRate ?? 0,
            tenantId: access.tenantId,
          },
        })

        if (ingredients && ingredients.length > 0) {
          await tx.productIngredient.createMany({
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

        const inventoryItem = await tx.inventoryItem.create({
          data: {
            name,
            sku: sku || null,
            unit: 'PCS',
            category: category || null,
            itemType: 'FINISHED_PRODUCT',
            purchasePrice: 0,
            salePrice: salePrice ?? 0,
            currentStock: 0,
            tenantId: access.tenantId,
          },
        })

        const result = await tx.product.findFirst({
          where: { id: product.id, tenantId: access.tenantId, isDeleted: false },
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
        if (!result) throw new Error('PRODUCT_CREATE_INTEGRITY_FAILURE')
        return { product: result, inventoryItem }
      }, { isolationLevel: 'Serializable' })

      return NextResponse.json(created)
    }

    // -------------------------------------------------------
    // UPDATE - Update product and its BOM
    // -------------------------------------------------------
    if (action === 'update') {
      const { tenantId, id, data } = body
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      if (typeof id !== 'string' || !id || !data || typeof data !== 'object' ||
          (data.ingredients !== undefined && !await hasOnlyTenantIngredients(data.ingredients, access.tenantId))) {
        return NextResponse.json({ error: 'Every BOM ingredient must have a valid positive quantity and belong to the selected business.' }, { status: 422 })
      }
      const { name, description, sku, category, salePrice, gstRate, ingredients } = data

      try {
        const result = await db.$transaction(async (tx) => {
          const existing = await tx.product.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!existing) throw new Error('PRODUCT_NOT_FOUND')

          // Resolve the linked inventory row using the OLD name before applying a rename.
          const linkedInventory = await tx.inventoryItem.findFirst({
            where: {
              tenantId: access.tenantId,
              itemType: 'FINISHED_PRODUCT',
              name: existing.name,
              isDeleted: false,
            },
          })

          const productUpdate = await tx.product.updateMany({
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
          if (productUpdate.count !== 1) throw new Error('PRODUCT_NOT_FOUND')

          if (ingredients !== undefined) {
            await tx.productIngredient.deleteMany({ where: { productId: id } })
            if (ingredients.length > 0) {
              await tx.productIngredient.createMany({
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

          if (linkedInventory) {
            const inventoryUpdate = await tx.inventoryItem.updateMany({
              where: { id: linkedInventory.id, tenantId: access.tenantId, isDeleted: false },
              data: {
                ...(name !== undefined && { name }),
                ...(sku !== undefined && { sku: sku || null }),
                ...(category !== undefined && { category: category || null }),
                ...(salePrice !== undefined && { salePrice }),
              },
            })
            if (inventoryUpdate.count !== 1) throw new Error('PRODUCT_INVENTORY_LINK_CONFLICT')
          }

          const product = await tx.product.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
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
          if (!product) throw new Error('PRODUCT_NOT_FOUND')
          return product
        }, { isolationLevel: 'Serializable' })

        return NextResponse.json({ product: result })
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'PRODUCT_NOT_FOUND') return NextResponse.json({ error: 'Product not found' }, { status: 404 })
        if (code === 'PRODUCT_INVENTORY_LINK_CONFLICT' || code.includes('P2034')) {
          return NextResponse.json({ error: 'Product or linked inventory changed concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
    }

    // -------------------------------------------------------
    // DELETE - Delete a product
    // -------------------------------------------------------
    if (action === 'delete') {
      const { tenantId, id } = body
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      if (typeof id !== 'string' || !id) {
        return NextResponse.json({ error: 'A valid product ID is required' }, { status: 400 })
      }

      try {
        await db.$transaction(async (tx) => {
          const product = await tx.product.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
            select: { id: true },
          })
          if (!product) throw new Error('PRODUCT_NOT_FOUND')

          // Archive the product without deleting its BOM rows. The product is
          // soft-deleted, so retaining its recipe preserves recoverable setup
          // data and avoids an irreversible cascade-like loss on archive.
          const deleted = await tx.product.updateMany({
            where: { id, tenantId: access.tenantId, isDeleted: false },
            data: { isDeleted: true, deletedAt: new Date() },
          })
          if (deleted.count !== 1) throw new Error('PRODUCT_DELETE_CONFLICT')
        }, { isolationLevel: 'Serializable' })

        // Preserve linked finished-goods inventory and its stock history.
        return NextResponse.json({ success: true })
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'PRODUCT_NOT_FOUND') return NextResponse.json({ error: 'Product not found' }, { status: 404 })
        if (code === 'PRODUCT_DELETE_CONFLICT' || code.includes('P2034')) {
          return NextResponse.json({ error: 'Product changed concurrently. Refresh and retry.' }, { status: 409 })
        }
        throw error
      }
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
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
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

          const finishedItem = await tx.inventoryItem.findFirst({
            where: {
              tenantId: access.tenantId,
              itemType: 'FINISHED_PRODUCT',
              name: product.name,
              isDeleted: false,
            },
          })
          if (!finishedItem) throw new Error('PRODUCTION_FINISHED_ITEM_MISSING')

          const valuation = calculateProductionValuation(
            product.ingredients.map(ingredient => ({
              inventoryItemId: ingredient.inventoryItemId,
              quantityPerUnit: ingredient.quantity,
              purchasePrice: ingredient.inventoryItem.purchasePrice,
              currentStock: ingredient.inventoryItem.currentStock,
            })),
            productionQuantity,
            {
              currentStock: finishedItem.currentStock,
              purchasePrice: finishedItem.purchasePrice,
            },
          )

          // Conditional stock/value updates and version checks ensure a stale
          // BOM or valuation snapshot cannot overwrite a concurrent stock move.
          for (const change of valuation.ingredientChanges) {
            const snapshot = product.ingredients.find(item => item.inventoryItemId === change.inventoryItemId)
            if (!snapshot) throw new Error('PRODUCTION_STOCK_CONFLICT')
            const changed = await tx.inventoryItem.updateMany({
              where: {
                id: change.inventoryItemId,
                tenantId: access.tenantId,
                isDeleted: false,
                currentStock: snapshot.inventoryItem.currentStock,
                purchasePrice: snapshot.inventoryItem.purchasePrice,
                version: snapshot.inventoryItem.version,
              },
              data: {
                currentStock: change.newStock,
                value: change.newValue,
                version: { increment: 1 },
              },
            })
            if (changed.count !== 1) throw new Error('PRODUCTION_STOCK_CONFLICT')
          }

          const finishedStock = await tx.inventoryItem.updateMany({
            where: {
              id: finishedItem.id,
              tenantId: access.tenantId,
              isDeleted: false,
              currentStock: finishedItem.currentStock,
              purchasePrice: finishedItem.purchasePrice,
              version: finishedItem.version,
            },
            data: {
              currentStock: valuation.finishedStock,
              value: valuation.finishedValue,
              purchasePrice: valuation.finishedPurchasePrice,
              version: { increment: 1 },
            },
          })
          if (finishedStock.count !== 1) throw new Error('PRODUCTION_STOCK_CONFLICT')

          return {
            shortages: [],
            finishedProductStock: valuation.finishedStock,
            productName: product.name,
            totalProductionCost: valuation.totalProductionCost,
            finishedProductUnitCost: valuation.finishedPurchasePrice,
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
          totalProductionCost: production.totalProductionCost,
          finishedProductUnitCost: production.finishedProductUnitCost,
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
        if (code === 'PRODUCTION_BOM_INVALID_QUANTITY' || code === 'PRODUCTION_VALUATION_INVALID') {
          return NextResponse.json({ error: 'Product BOM contains an invalid ingredient quantity' }, { status: 400 })
        }
        if (code === 'PRODUCTION_FINISHED_ITEM_MISSING') {
          return NextResponse.json({ error: 'Finished-product inventory item is missing. Create or repair it before production.' }, { status: 409 })
        }
        if (code === 'PRODUCTION_INSUFFICIENT_STOCK') {
          return NextResponse.json({ error: 'Insufficient raw material stock. No inventory was changed.' }, { status: 409 })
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
