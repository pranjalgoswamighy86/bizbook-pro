import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID is required' }, { status: 400 })
    }

    // List audit logs with filters
    // v6.5: MAIN_ADMIN sees ALL logs. JUNIOR_ADMIN sees only DATA_ENTRY users' logs.
    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN', 'JUNIOR_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { userId, actionType, entityType, startDate, endDate, page = 1, pageSize = 50 } = body
      if (!Number.isInteger(page) || page < 1 || page > 1000000 ||
          !Number.isInteger(pageSize) || pageSize < 1) {
        return NextResponse.json({ error: 'Page and page size must be positive whole numbers.' }, { status: 400 })
      }
      const normalizedPageSize = Math.min(pageSize, 200)
      const where: Record<string, unknown> = { tenantId: access.tenantId }

      // JUNIOR_ADMIN can see only logs created by DATA_ENTRY users in this tenant.
      if (access.role === 'JUNIOR_ADMIN') {
        const dataEntryUsers = await db.userTenant.findMany({
          where: { tenantId: access.tenantId, role: 'DATA_ENTRY' },
          select: { userId: true },
        })
        const allowedUserIds = dataEntryUsers.map((user) => user.userId)
        if (userId && !allowedUserIds.includes(userId)) {
          return NextResponse.json({ error: 'You cannot view audit logs for this user.' }, { status: 403 })
        }
        where.userId = userId || { in: allowedUserIds }
      } else if (userId) {
        where.userId = userId
      }
      if (actionType) where.action = actionType
      if (entityType) where.entityType = entityType
      if (startDate || endDate) {
        const start = startDate ? new Date(startDate) : null
        const end = endDate ? new Date(endDate) : null
        if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime())) ||
            (start && end && start > end)) {
          return NextResponse.json({ error: 'Audit date range is invalid.' }, { status: 422 })
        }
        const createdAt: Record<string, Date> = {}
        if (start) createdAt.gte = start
        if (end) createdAt.lte = end
        where.createdAt = createdAt
      }

      const [logs, total] = await Promise.all([
        db.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * normalizedPageSize,
          take: normalizedPageSize,
        }),
        db.auditLog.count({ where }),
      ])

      return NextResponse.json({ logs, total, page, pageSize: normalizedPageSize })
    }

    // Create an audit log entry
    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { auditAction, entityType, entityId, entityName, changes } = body
      const log = await db.auditLog.create({
        data: {
          tenantId: access.tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: auditAction,
          entityType,
          entityId: entityId || null,
          entityName: entityName || null,
          changes: changes ? JSON.stringify(changes) : null,
        },
      })
      return NextResponse.json({ log })
    }

    // Get filter options (distinct values for filters)
    if (action === 'filter-options') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN', 'JUNIOR_ADMIN'])
      if (access instanceof NextResponse) return access

      const where: Record<string, unknown> = { tenantId: access.tenantId }
      if (access.role === 'JUNIOR_ADMIN') {
        const dataEntryUsers = await db.userTenant.findMany({
          where: { tenantId: access.tenantId, role: 'DATA_ENTRY' },
          select: { userId: true },
        })
        where.userId = { in: dataEntryUsers.map((user) => user.userId) }
      }

      const [users, actionTypes, entityTypes] = await Promise.all([
        db.auditLog.findMany({
          where,
          select: { userId: true, userName: true },
          distinct: ['userId'],
          orderBy: { userName: 'asc' },
        }),
        db.auditLog.findMany({
          where,
          select: { action: true },
          distinct: ['action'],
          orderBy: { action: 'asc' },
        }),
        db.auditLog.findMany({
          where,
          select: { entityType: true },
          distinct: ['entityType'],
          orderBy: { entityType: 'asc' },
        }),
      ])

      return NextResponse.json({
        users: users.filter((user) => user.userId).map((user) => ({ id: user.userId, name: user.userName })),
        actionTypes: actionTypes.map((item) => item.action),
        entityTypes: entityTypes.map((item) => item.entityType),
      })
    }

    return NextResponse.json({ error: 'Invalid action. Use: list, create, filter-options' }, { status: 400 })
  } catch (error) {
    console.error('Audit log error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
