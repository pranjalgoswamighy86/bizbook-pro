import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID is required' }, { status: 400 })
    }

    // List all price lists
    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const priceLists = await db.priceList.findMany({
        where: { tenantId, isActive: true },
        include: {
          items: {
            include: {
              inventoryItem: { select: { id: true, name: true, sku: true, unit: true, salePrice: true } },
            },
            orderBy: { inventoryItem: { name: 'asc' } },
          },
        },
        orderBy: { name: 'asc' },
      })

      return NextResponse.json({ priceLists })
    }

    // Get a single price list with items
    if (action === 'get') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      const priceList = await db.priceList.findUnique({
        where: { id },
        include: {
          items: {
            include: {
              inventoryItem: { select: { id: true, name: true, sku: true, unit: true, salePrice: true } },
            },
            orderBy: { inventoryItem: { name: 'asc' } },
          },
        },
      })
      if (!priceList || priceList.tenantId !== tenantId) {
        return NextResponse.json({ error: 'Price list not found' }, { status: 404 })
      }
      return NextResponse.json({ priceList })
    }

    // Create a new price list
    if (action === 'create') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const rawData = body.data
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'Invalid price list data' }, { status: 400 })
      }
      const { name, description, isDefault } = rawData
      const requestedItems = rawData.items === undefined ? [] : rawData.items
      if (typeof name !== 'string' || !name.trim()) {
        return NextResponse.json({ error: 'Price list name is required.' }, { status: 422 })
      }
      if (!Array.isArray(requestedItems)) {
        return NextResponse.json({ error: 'Price list items must be provided as a list.' }, { status: 422 })
      }

      const validatedItems: Array<{ inventoryItemId: string; price: number }> = []
      const itemIds = new Set<string>()
      for (const item of requestedItems) {
        if (!item || typeof item !== 'object' || Array.isArray(item) ||
            typeof item.inventoryItemId !== 'string' || !item.inventoryItemId.trim()) {
          return NextResponse.json({ error: 'Each price list item must reference an inventory item.' }, { status: 422 })
        }
        const itemPrice = Number(item.price)
        if (!Number.isFinite(itemPrice) || itemPrice < 0) {
          return NextResponse.json({ error: 'Item prices must be valid non-negative numbers.' }, { status: 422 })
        }
        if (itemIds.has(item.inventoryItemId)) {
          return NextResponse.json({ error: 'An inventory item can appear only once in a price list.' }, { status: 422 })
        }
        itemIds.add(item.inventoryItemId)
        validatedItems.push({ inventoryItemId: item.inventoryItemId, price: itemPrice })
      }

      if (itemIds.size > 0) {
        const ownedItems = await db.inventoryItem.findMany({
          where: { id: { in: [...itemIds] }, tenantId: access.tenantId, isDeleted: false },
          select: { id: true },
        })
        if (ownedItems.length !== itemIds.size) {
          return NextResponse.json({ error: 'One or more inventory items were not found in this business.' }, { status: 404 })
        }
      }

      const priceList = await db.$transaction(async (tx) => {
        if (isDefault) {
          await tx.priceList.updateMany({
            where: { tenantId: access.tenantId, isDefault: true },
            data: { isDefault: false },
          })
        }
        const created = await tx.priceList.create({
          data: {
            tenantId: access.tenantId,
            name: name.trim(),
            description: description || null,
            isDefault: Boolean(isDefault),
          },
        })
        if (validatedItems.length > 0) {
          await tx.priceListItem.createMany({
            data: validatedItems.map((item) => ({
              priceListId: created.id,
              inventoryItemId: item.inventoryItemId,
              price: item.price,
            })),
          })
        }
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'CREATE',
            entityType: 'PriceList',
            entityId: created.id,
            entityName: created.name,
            changes: JSON.stringify({ itemCount: validatedItems.length, isDefault: Boolean(isDefault) }),
          },
        })
        return created
      })

      return NextResponse.json({ priceList })
    }



    if (action === 'update') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id, data } = body
      // v6.30.3: SECURITY FIX — verify the price list belongs to this tenant
      // before updating. Was: db.priceList.update({ where: { id } }) with no
      // tenant check → cross-tenant mutation hole. Also fixes the audit-log
      // actor (was from body, forgeable; now from auth context).
      const existing = await db.priceList.findFirst({
        where: { id, tenantId: access.tenantId, isActive: true },
        select: { id: true },
      })
      if (!existing) {
        return NextResponse.json({ error: 'Price list not found' }, { status: 404 })
      }

      if (data.isDefault) {
        await db.priceList.updateMany({
          where: { tenantId: access.tenantId, isDefault: true },
          data: { isDefault: false },
        })
      }

      const priceList = await db.priceList.update({
        where: { id },
        data: {
          name: data.name,
          description: data.description || null,
          isDefault: data.isDefault,
        },
      })

      // Audit log
      await db.auditLog.create({
        data: {
          tenantId: access.tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'UPDATE',
          entityType: 'PriceList',
          entityId: id,
          entityName: data.name,
        },
      })

      return NextResponse.json({ priceList })
    }

    // Delete a price list
    if (action === 'delete') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      // v6.30.3: SECURITY FIX — same tenant-ownership check as update.
      const existing = await db.priceList.findFirst({
        where: { id, tenantId: access.tenantId, isActive: true },
        select: { id: true, name: true },
      })
      if (!existing) {
        return NextResponse.json({ error: 'Price list not found' }, { status: 404 })
      }
      const priceList = await db.priceList.update({
        where: { id },
        data: { isActive: false },
      })

      // Audit log
      await db.auditLog.create({
        data: {
          tenantId: access.tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'DELETE',
          entityType: 'PriceList',
          entityId: id,
          entityName: priceList.name,
        },
      })

      return NextResponse.json({ success: true })
    }

    // Set/update prices for items in a price list
    if (action === 'set-prices') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { priceListId, prices } = body // prices: [{ inventoryItemId, price }]
      if (typeof priceListId !== 'string' || !priceListId.trim() || !Array.isArray(prices)) {
        return NextResponse.json({ error: 'A price list and a list of item prices are required.' }, { status: 400 })
      }

      const ownedList = await db.priceList.findFirst({
        where: { id: priceListId, tenantId: access.tenantId, isActive: true },
        select: { id: true, name: true },
      })
      if (!ownedList) return NextResponse.json({ error: 'Price list not found' }, { status: 404 })

      const validatedPrices: Array<{ inventoryItemId: string; price: number }> = []
      const itemIds = new Set<string>()
      for (const item of prices) {
        if (!item || typeof item !== 'object' || Array.isArray(item) ||
            typeof item.inventoryItemId !== 'string' || !item.inventoryItemId.trim()) {
          return NextResponse.json({ error: 'Each price must reference an inventory item.' }, { status: 422 })
        }
        const itemPrice = Number(item.price)
        if (!Number.isFinite(itemPrice) || itemPrice < 0) {
          return NextResponse.json({ error: 'Item prices must be valid non-negative numbers.' }, { status: 422 })
        }
        if (itemIds.has(item.inventoryItemId)) {
          return NextResponse.json({ error: 'An inventory item can appear only once in a price list.' }, { status: 422 })
        }
        itemIds.add(item.inventoryItemId)
        validatedPrices.push({ inventoryItemId: item.inventoryItemId, price: itemPrice })
      }

      if (itemIds.size > 0) {
        const ownedItems = await db.inventoryItem.findMany({
          where: { id: { in: [...itemIds] }, tenantId: access.tenantId, isDeleted: false },
          select: { id: true },
        })
        if (ownedItems.length !== itemIds.size) {
          return NextResponse.json({ error: 'One or more inventory items were not found in this business.' }, { status: 404 })
        }
      }

      const priceList = await db.$transaction(async (tx) => {
        const existingItems = await tx.priceListItem.findMany({ where: { priceListId } })
        const newItemIds = new Set(validatedPrices.map((item) => item.inventoryItemId))
        const toDelete = existingItems.filter((item) => !newItemIds.has(item.inventoryItemId))
        if (toDelete.length > 0) {
          await tx.priceListItem.deleteMany({ where: { id: { in: toDelete.map((item) => item.id) } } })
        }

        for (const item of validatedPrices) {
          const existing = existingItems.find((row) => row.inventoryItemId === item.inventoryItemId)
          if (existing) {
            await tx.priceListItem.update({
              where: { id: existing.id },
              data: { price: item.price },
            })
          } else {
            await tx.priceListItem.create({
              data: { priceListId, inventoryItemId: item.inventoryItemId, price: item.price },
            })
          }
        }

        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'UPDATE',
            entityType: 'PriceList',
            entityId: priceListId,
            entityName: ownedList.name,
            changes: JSON.stringify({ itemCount: validatedPrices.length }),
          },
        })

        return tx.priceList.findFirst({
          where: { id: priceListId, tenantId: access.tenantId, isActive: true },
          include: {
            items: {
              include: {
                inventoryItem: { select: { id: true, name: true, sku: true, unit: true, salePrice: true } },
              },
            },
          },
        })
      })

      if (!priceList) return NextResponse.json({ error: 'Price list not found' }, { status: 404 })
      return NextResponse.json({ priceList })
    }

    // Get inventory items for price editing
    if (action === 'inventory-items') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const items = await db.inventoryItem.findMany({
        where: { tenantId: access.tenantId, isDeleted: false },
        select: { id: true, name: true, sku: true, unit: true, salePrice: true, purchasePrice: true },
        orderBy: { name: 'asc' },
      })
      return NextResponse.json({ items })
    }

    return NextResponse.json({ error: 'Invalid action. Use: list, get, create, update, delete, set-prices, inventory-items' }, { status: 400 })
  } catch (error) {
    console.error('Price list error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
