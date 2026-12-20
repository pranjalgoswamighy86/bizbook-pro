import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth } from '@/lib/api-helpers'

const MAX_PAGE_SIZE = 50
const MAX_MUTATION_IDS = 50

function parseNotificationIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MUTATION_IDS) return null
  if (!value.every((id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 128)) return null
  return [...new Set(value as string[])]
}

async function getAllowedTenantIds(userId: string, requestedTenantId?: string) {
  // Match the business API authorization contract: an active UserTenant
  // membership is required even when the User row still has a legacy
  // primary tenantId. A stale primary pointer must never restore revoked access.
  const memberships = await db.userTenant.findMany({
    where: {
      userId,
      tenant: { isDeleted: false },
      ...(requestedTenantId ? { tenantId: requestedTenantId } : {}),
    },
    select: { tenantId: true },
  })
  const ids = [...new Set(memberships.map((membership) => membership.tenantId))]
  if (requestedTenantId && !ids.includes(requestedTenantId)) return null
  return requestedTenantId ? ids.filter((id) => id === requestedTenantId) : ids
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const requestedTenantId = req.nextUrl.searchParams.get('tenantId') || undefined
    const tenantIds = await getAllowedTenantIds(auth.userId, requestedTenantId)
    if (!tenantIds) return NextResponse.json({ error: 'Tenant access denied' }, { status: 403 })
    if (!tenantIds.length) return NextResponse.json({ success: true, notifications: [], unreadCount: 0, hasMore: false, nextCursor: null })

    const rawLimit = Number(req.nextUrl.searchParams.get('limit') || 30)
    const limit = Number.isFinite(rawLimit) ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(rawLimit))) : 30
    const cursor = req.nextUrl.searchParams.get('cursor')
    const where = { recipientUserId: auth.userId, tenantId: { in: tenantIds }, archivedAt: null }

    let cursorArgs: { cursor?: { id: string }; skip?: number } = {}
    if (cursor) {
      const ownedCursor = await db.notification.findFirst({
        where: { id: cursor, recipientUserId: auth.userId, tenantId: { in: tenantIds }, archivedAt: null },
        select: { id: true },
      })
      if (!ownedCursor) return NextResponse.json({ error: 'Invalid notification cursor' }, { status: 400 })
      cursorArgs = { cursor: { id: ownedCursor.id }, skip: 1 }
    }

    const [rows, unreadCount] = await Promise.all([
      db.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...cursorArgs,
        select: {
          id: true, tenantId: true, type: true, title: true, body: true, link: true,
          ticketId: true, replyId: true, readAt: true, createdAt: true,
        },
      }),
      db.notification.count({ where: { ...where, readAt: null } }),
    ])
    const hasMore = rows.length > limit
    const notifications = hasMore ? rows.slice(0, limit) : rows
    return NextResponse.json({
      success: true,
      notifications,
      unreadCount,
      hasMore,
      nextCursor: hasMore ? notifications[notifications.length - 1]?.id ?? null : null,
    })
  } catch (error) {
    console.error('[NOTIFICATIONS] GET failed:', error)
    return NextResponse.json({ error: 'Unable to load notifications' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json().catch(() => null)
    if (!body || typeof body.action !== 'string') {
      return NextResponse.json({ error: 'A valid action is required' }, { status: 400 })
    }
    const requestedTenantId = typeof body.tenantId === 'string' ? body.tenantId : undefined
    const tenantIds = await getAllowedTenantIds(auth.userId, auth.user.tenantId, requestedTenantId)
    if (!tenantIds) return NextResponse.json({ error: 'Tenant access denied' }, { status: 403 })
    const scopedWhere = { recipientUserId: auth.userId, tenantId: { in: tenantIds }, archivedAt: null }

    if (body.action === 'read-all') {
      const result = await db.notification.updateMany({
        where: { ...scopedWhere, readAt: null },
        data: { readAt: new Date() },
      })
      return NextResponse.json({ success: true, updated: result.count })
    }

    const ids = parseNotificationIds(body.notificationIds)
    if (!ids) return NextResponse.json({ error: 'Provide 1–50 valid notification IDs' }, { status: 400 })

    if (body.action === 'read') {
      const result = await db.notification.updateMany({
        where: { ...scopedWhere, id: { in: ids } },
        data: { readAt: new Date() },
      })
      return NextResponse.json({ success: true, updated: result.count })
    }

    if (body.action === 'archive') {
      const result = await db.notification.updateMany({
        where: { ...scopedWhere, id: { in: ids } },
        data: { archivedAt: new Date() },
      })
      return NextResponse.json({ success: true, archived: result.count })
    }

    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 })
  } catch (error) {
    console.error('[NOTIFICATIONS] POST failed:', error)
    return NextResponse.json({ error: 'Unable to update notifications' }, { status: 500 })
  }
}
