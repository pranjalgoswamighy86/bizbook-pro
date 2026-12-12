import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID is required' }, { status: 400 })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { search, expiryStatus, productId } = body
      const where: Record<string, unknown> = { tenantId, isActive: true }

      if (productId) where.inventoryItemId = productId
      if (search) {
        where.OR = [
          { batchNumber: { contains: search } },
          { supplier: { contains: search } },
          { inventoryItem: { name: { contains: search } } },
        ]
      }

      const batches = await db.batch.findMany({
        where,
        include: {
          inventoryItem: { select: { id: true, name: true, sku: true, unit: true } },
        },
        orderBy: { expiryDate: 'asc' },
      })

      const now = new Date()
      const thirtyDaysFromNow = new Date(now.getTime() + 30 * 86400000)
      const sixtyDaysFromNow = new Date(now.getTime() + 60 * 86400000)
      const ninetyDaysFromNow = new Date(now.getTime() + 90 * 86400000)

      // Add computed expiry status
      const enriched = batches.map(b => {
        let status = 'valid'
        if (b.expiryDate) {
          const expDate = new Date(b.expiryDate)
          if (expDate <= now) status = 'expired'
          else if (expDate <= thirtyDaysFromNow) status = 'critical'
          else if (expDate <= sixtyDaysFromNow) status = 'near-expiry-60'
          else if (expDate <= ninetyDaysFromNow) status = 'near-expiry-90'
        }

        return { ...b, expiryStatus: status }
      })

      // Filter by expiry status if requested
      let filtered = enriched
      if (expiryStatus === 'expired') filtered = enriched.filter(b => b.expiryStatus === 'expired')
      else if (expiryStatus === 'near-expiry') filtered = enriched.filter(b => ['critical', 'near-expiry-60', 'near-expiry-90'].includes(b.expiryStatus))
      else if (expiryStatus === 'critical') filtered = enriched.filter(b => b.expiryStatus === 'critical')

      const summary = {
        total: enriched.length,
        expired: enriched.filter(b => b.expiryStatus === 'expired').length,
        critical: enriched.filter(b => b.expiryStatus === 'critical').length,
        nearExpiry60: enriched.filter(b => b.expiryStatus === 'near-expiry-60').length,
        nearExpiry90: enriched.filter(b => b.expiryStatus === 'near-expiry-90').length,
        valid: enriched.filter(b => b.expiryStatus === 'valid').length,
      }

      return NextResponse.json({ batches: filtered, summary })
    }

    if (action === 'create') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const rawData = body.data
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'Invalid batch data' }, { status: 400 })
      }
      const { inventoryItemId, batchNumber, manufacturingDate, expiryDate, quantity, supplier, notes } = rawData
      if (typeof inventoryItemId !== 'string' || !inventoryItemId.trim() || typeof batchNumber !== 'string' || !batchNumber.trim()) {
        return NextResponse.json({ error: 'An inventory item and batch number are required.' }, { status: 400 })
      }

      const normalizedQuantity = Number(quantity ?? 0)
      if (!Number.isFinite(normalizedQuantity) || normalizedQuantity < 0) {
        return NextResponse.json({ error: 'Batch quantity must be a valid non-negative number.' }, { status: 422 })
      }
      const normalizedManufacturingDate = manufacturingDate ? new Date(manufacturingDate) : null
      const normalizedExpiryDate = expiryDate ? new Date(expiryDate) : null
      if ((normalizedManufacturingDate && Number.isNaN(normalizedManufacturingDate.getTime())) ||
          (normalizedExpiryDate && Number.isNaN(normalizedExpiryDate.getTime()))) {
        return NextResponse.json({ error: 'Batch dates must be valid dates.' }, { status: 422 })
      }
      if (normalizedManufacturingDate && normalizedExpiryDate && normalizedExpiryDate < normalizedManufacturingDate) {
        return NextResponse.json({ error: 'Expiry date cannot be before the manufacturing date.' }, { status: 422 })
      }

      const inventoryItem = await db.inventoryItem.findFirst({
        where: { id: inventoryItemId, tenantId: access.tenantId, isDeleted: false },
        select: { id: true },
      })
      if (!inventoryItem) return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })

      const batch = await db.$transaction(async (tx) => {
        const created = await tx.batch.create({
          data: {
            tenantId: access.tenantId,
            inventoryItemId,
            batchNumber: batchNumber.trim(),
            manufacturingDate: normalizedManufacturingDate,
            expiryDate: normalizedExpiryDate,
            quantity: normalizedQuantity,
            supplier: supplier || null,
            notes: notes || null,
          },
          include: { inventoryItem: { select: { name: true } } },
        })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'CREATE',
            entityType: 'Batch',
            entityId: created.id,
            entityName: created.inventoryItem.name + ' - ' + created.batchNumber,
            changes: JSON.stringify({ batchNumber: created.batchNumber, quantity: normalizedQuantity, expiryDate: normalizedExpiryDate }),
          },
        })
        return created
      })

      return NextResponse.json({ batch })
    }



    if (action === 'update') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id, data } = body
      // v6.30.3: SECURITY FIX — verify the batch belongs to this tenant
      // before updating. Was: db.batch.update({ where: { id } }) with no
      // tenant check → cross-tenant mutation hole. Also fixes the
      // audit-log actor: was taken from body (forgeable) now from auth.
      const existing = await db.batch.findFirst({
        where: { id, tenantId: access.tenantId, isActive: true },
        select: { id: true },
      })
      if (!existing) {
        return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
      }
      const updateData: Record<string, unknown> = {}
      if (data.batchNumber !== undefined) updateData.batchNumber = data.batchNumber
      if (data.manufacturingDate !== undefined) updateData.manufacturingDate = data.manufacturingDate ? new Date(data.manufacturingDate) : null
      if (data.expiryDate !== undefined) updateData.expiryDate = data.expiryDate ? new Date(data.expiryDate) : null
      if (data.quantity !== undefined) {
        const quantity = Number(data.quantity)
        if (!Number.isFinite(quantity) || quantity < 0) {
          return NextResponse.json({ error: 'Batch quantity must be a valid non-negative number.' }, { status: 422 })
        }
        updateData.quantity = quantity
      }
      if (data.supplier !== undefined) updateData.supplier = data.supplier
      if (data.notes !== undefined) updateData.notes = data.notes
      if (data.isActive !== undefined) updateData.isActive = data.isActive

      const batch = await db.batch.update({
        where: { id },
        data: updateData,
        include: { inventoryItem: { select: { name: true } } },
      })

      // Audit log
      await db.auditLog.create({
        data: {
          tenantId: access.tenantId, // v6.30.3: use access.tenantId (auth-verified)
          userId: access.userId, // v6.30.3: from auth context, not body (forgeable)
          userName: access.user.name,
          action: 'UPDATE',
          entityType: 'Batch',
          entityId: id,
          entityName: `${batch.inventoryItem.name} - ${batch.batchNumber}`,
          changes: JSON.stringify(data),
        },
      })

      return NextResponse.json({ batch })
    }

    if (action === 'delete') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      // v6.30.3: SECURITY FIX — same tenant-ownership check as update.
      const existing = await db.batch.findFirst({
        where: { id, tenantId: access.tenantId, isActive: true },
        select: { id: true },
      })
      if (!existing) {
        return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
      }
      const batch = await db.batch.update({
        where: { id },
        data: { isActive: false },
        include: { inventoryItem: { select: { name: true } } },
      })

      // Audit log
      await db.auditLog.create({
        data: {
          tenantId: access.tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'DELETE',
          entityType: 'Batch',
          entityId: id,
          entityName: `${batch.inventoryItem.name} - ${batch.batchNumber}`,
        },
      })

      return NextResponse.json({ success: true })
    }

    // Get inventory items for dropdown
    if (action === 'inventory-items') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const items = await db.inventoryItem.findMany({
        where: { tenantId: access.tenantId, isDeleted: false },
        select: { id: true, name: true, sku: true, unit: true },
        orderBy: { name: 'asc' },
      })
      return NextResponse.json({ items })
    }

    return NextResponse.json({ error: 'Invalid action. Use: list, create, update, delete, inventory-items' }, { status: 400 })
  } catch (error) {
    console.error('Batch error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
