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

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { search, expiryStatus, productId } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId, isActive: true }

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
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, data } = body
      if (typeof id !== 'string' || !id.trim() || !data || typeof data !== 'object' || Array.isArray(data)) {
        return NextResponse.json({ error: 'Valid batch ID and update data are required.' }, { status: 400 })
      }

      const updateData: Record<string, unknown> = {}
      if (data.batchNumber !== undefined) {
        if (typeof data.batchNumber !== 'string' || !data.batchNumber.trim()) {
          return NextResponse.json({ error: 'Batch number is required.' }, { status: 422 })
        }
        updateData.batchNumber = data.batchNumber.trim()
      }
      const parseOptionalDate = (value: unknown, field: string): Date | null => {
        if (value === null || value === '') return null
        const parsed = new Date(value as string | number)
        if (Number.isNaN(parsed.getTime())) throw new Error(`BATCH_INVALID_${field.toUpperCase()}`)
        return parsed
      }
      try {
        if (data.manufacturingDate !== undefined) updateData.manufacturingDate = parseOptionalDate(data.manufacturingDate, 'manufacturingDate')
        if (data.expiryDate !== undefined) updateData.expiryDate = parseOptionalDate(data.expiryDate, 'expiryDate')
      } catch {
        return NextResponse.json({ error: 'Batch dates must be valid dates.' }, { status: 422 })
      }
      if (data.quantity !== undefined) {
        const quantity = Number(data.quantity)
        if (!Number.isFinite(quantity) || quantity < 0) {
          return NextResponse.json({ error: 'Batch quantity must be a valid non-negative number.' }, { status: 422 })
        }
        updateData.quantity = quantity
      }
      if (data.supplier !== undefined) {
        if (data.supplier !== null && typeof data.supplier !== 'string') return NextResponse.json({ error: 'Supplier must be text.' }, { status: 422 })
        updateData.supplier = typeof data.supplier === 'string' ? data.supplier.trim() || null : null
      }
      if (data.notes !== undefined) {
        if (data.notes !== null && typeof data.notes !== 'string') return NextResponse.json({ error: 'Notes must be text.' }, { status: 422 })
        updateData.notes = typeof data.notes === 'string' ? data.notes.trim() || null : null
      }
      if (data.isActive !== undefined) {
        if (typeof data.isActive !== 'boolean') return NextResponse.json({ error: 'Active status must be boolean.' }, { status: 422 })
        updateData.isActive = data.isActive
      }
      if (Object.keys(updateData).length === 0) return NextResponse.json({ error: 'No valid batch fields were provided.' }, { status: 400 })

      const batch = await db.$transaction(async (tx) => {
        const existing = await tx.batch.findFirst({
          where: { id, tenantId: access.tenantId, isActive: true },
          select: { id: true, manufacturingDate: true, expiryDate: true },
        })
        if (!existing) throw new Error('BATCH_NOT_FOUND')

        const manufacturingDate = Object.prototype.hasOwnProperty.call(updateData, 'manufacturingDate')
          ? updateData.manufacturingDate as Date | null
          : existing.manufacturingDate
        const expiryDate = Object.prototype.hasOwnProperty.call(updateData, 'expiryDate')
          ? updateData.expiryDate as Date | null
          : existing.expiryDate
        if (manufacturingDate && expiryDate && expiryDate < manufacturingDate) throw new Error('BATCH_EXPIRY_BEFORE_MANUFACTURE')

        // Conditional tenant-scoped mutation closes the lookup/update TOCTOU gap.
        const changed = await tx.batch.updateMany({
          where: { id, tenantId: access.tenantId, isActive: true },
          data: updateData,
        })
        if (changed.count !== 1) throw new Error('BATCH_NOT_FOUND')

        const updated = await tx.batch.findFirst({
          where: { id, tenantId: access.tenantId },
          include: { inventoryItem: { select: { name: true } } },
        })
        if (!updated) throw new Error('BATCH_NOT_FOUND')

        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'UPDATE',
            entityType: 'Batch',
            entityId: id,
            entityName: `${updated.inventoryItem.name} - ${updated.batchNumber}`,
            changes: JSON.stringify(updateData),
          },
        })
        return updated
      }, { isolationLevel: 'Serializable' })

      return NextResponse.json({ batch })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) {
        return NextResponse.json({ error: 'Valid batch ID is required.' }, { status: 400 })
      }

      await db.$transaction(async (tx) => {
        const archived = await tx.batch.updateMany({
          where: { id, tenantId: access.tenantId, isActive: true },
          data: { isActive: false },
        })
        if (archived.count !== 1) throw new Error('BATCH_NOT_FOUND')

        const batch = await tx.batch.findFirst({
          where: { id, tenantId: access.tenantId },
          include: { inventoryItem: { select: { name: true } } },
        })
        if (!batch) throw new Error('BATCH_NOT_FOUND')

        await tx.auditLog.create({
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
      }, { isolationLevel: 'Serializable' })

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
  } catch (error: any) {
    console.error('Batch error:', error)
    if (error?.message === 'BATCH_NOT_FOUND') {
      return NextResponse.json({ error: 'Batch not found or already changed.' }, { status: 404 })
    }
    if (error?.message === 'BATCH_EXPIRY_BEFORE_MANUFACTURE') {
      return NextResponse.json({ error: 'Expiry date cannot be before the manufacturing date.' }, { status: 422 })
    }
    if (error?.code === 'P2034') {
      return NextResponse.json({ error: 'The batch changed during this operation. Reload and try again.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
