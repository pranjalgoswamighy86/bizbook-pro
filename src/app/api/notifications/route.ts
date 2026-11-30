import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth } from '@/lib/api-helpers'

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const tenantId = req.nextUrl.searchParams.get('tenantId')
    const memberships = await db.userTenant.findMany({
      where: {
        userId: auth.userId,
        tenant: { isDeleted: false },
        ...(tenantId ? { tenantId } : {}),
      },
      select: { tenantId: true },
    })
    const tenantIds = memberships.map(m => m.tenantId)
    if (tenantId && !tenantIds.includes(tenantId)) {
      return NextResponse.json({ error: 'Tenant access denied' }, { status: 403 })
    }
    if (!tenantIds.length) return NextResponse.json({ success: true, notifications: [], unreadCount: 0 })

    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 30)
    const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 30
    const cursor = req.nextUrl.searchParams.get('cursor')
    const where = { recipientUserId: auth.userId, tenantId: { in: tenantIds }, archivedAt: null }
    const [notifications, unreadCount] = await Promise.all([
      db.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
      db.notification.count({ where: { ...where, readAt: null } }),
    ])
    return NextResponse.json({ success: true, notifications, unreadCount, nextCursor: notifications.length === limit ? notifications[notifications.length - 1].id : null })
  } catch (error) {
    console.error('[NOTIFICATIONS] GET failed:', error)
    return NextResponse.json({ error: 'Unable to load notifications' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const action = body?.action
    const notificationIds = Array.isArray(body?.notificationIds)
      ? body.notificationIds.filter((id: unknown): id is string => typeof id === 'string' && id.length <= 128).slice(0, 50)
      : []

    if (action === 'read' || action === 'archive') {
      if (!notificationIds.length) return NextResponse.json({ error: 'notificationIds required' }, { status: 400 })
      const data = action === 'read' ? { readAt: new Date() } : { archivedAt: new Date() }
      const result = await db.notification.updateMany({
        where: { id: { in: notificationIds }, recipientUserId: auth.userId },
        data,
      })
      return NextResponse.json({ success: true, updated: result.count })
    }

    if (action === 'read-all') {
      const tenantId = typeof body?.tenantId === 'string' ? body.tenantId : undefined
      const memberships = await db.userTenant.findMany({
        where: { userId: auth.userId, tenant: { isDeleted: false }, ...(tenantId ? { tenantId } : {}) },
        select: { tenantId: true },
      })
      const tenantIds = memberships.map(m => m.tenantId)
      if (tenantId && !tenantIds.includes(tenantId)) return NextResponse.json({ error: 'Tenant access denied' }, { status: 403 })
      const result = await db.notification.updateMany({
        where: { recipientUserId: auth.userId, tenantId: { in: tenantIds }, readAt: null, archivedAt: null },
        data: { readAt: new Date() },
      })
      return NextResponse.json({ success: true, updated: result.count })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('[NOTIFICATIONS] POST failed:', error)
    return NextResponse.json({ error: 'Unable to update notifications' }, { status: 500 })
  }
}
