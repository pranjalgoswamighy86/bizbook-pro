/**
 * Help Tickets Admin API (v4.63) — Super Admin only
 */

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth } from '@/lib/api-helpers'
import { isSystemAdminEmail } from '@/lib/system-admin'

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const user = await db.user.findUnique({ where: { id: auth.userId } })
    if (!user || !isSystemAdminEmail(user.email)) {
      return NextResponse.json({ error: 'Super Admin access required' }, { status: 403 })
    }

    const body = await req.json()
    const { action } = body

    if (action === 'access') {
      return NextResponse.json({ success: true, allowed: true })
    }

    if (action === 'list') {
      const tickets = await db.helpSupportTicket.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { replies: { orderBy: { createdAt: 'asc' } } },
      })
      return NextResponse.json({ success: true, tickets })
    }

    if (action === 'respond') {
      const { ticketId, adminResponse } = body
      if (!ticketId || !adminResponse?.trim()) {
        return NextResponse.json({ error: 'ticketId and adminResponse required' }, { status: 400 })
      }
      const ticket = await db.helpSupportTicket.findUnique({
        where: { id: ticketId },
        select: { id: true, userId: true, tenantId: true },
      })
      if (!ticket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })

      // Resolve legacy tickets without tenantId from the ticket owner's current primary tenant.
      const owner = await db.user.findUnique({
        where: { id: ticket.userId },
        select: { tenantId: true, isActive: true, isDeleted: true },
      })
      const tenantId = ticket.tenantId || owner?.tenantId
      const tenant = tenantId ? await db.tenant.findFirst({
        where: { id: tenantId, isDeleted: false },
        select: { id: true, name: true },
      }) : null
      const replyBody = adminResponse.trim()
      const replyId = `support-reply-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const recipients = tenant
        ? await db.userTenant.findMany({
            where: {
              tenantId: tenant.id,
              tenant: { isDeleted: false },
              user: { isActive: true, isDeleted: false },
            },
            select: { userId: true },
          })
        : []
      const recipientIds = [...new Set(recipients.map(r => r.userId))]
      const now = new Date()

      await db.$transaction(async tx => {
        await tx.supportTicketReply.create({
          data: { id: replyId, ticketId, senderUserId: auth.userId, senderType: 'ADMIN', body: replyBody },
        })
        await tx.helpSupportTicket.update({
          where: { id: ticketId },
          data: {
            ...(tenantId && !ticket.tenantId ? { tenantId } : {}),
            adminResponse: replyBody,
            adminRespondedBy: auth.userId,
            adminRespondedAt: now,
            status: 'RESOLVED',
          },
        })
        if (tenant && recipientIds.length) {
          await tx.notification.createMany({
            data: recipientIds.map(recipientUserId => ({
              tenantId: tenant.id,
              recipientUserId,
              type: 'SUPPORT_REPLY',
              title: 'Support team replied',
              body: replyBody.slice(0, 1200),
              link: '/dashboard',
              ticketId,
              replyId,
              dedupeKey: `support-reply:${replyId}:${recipientUserId}`,
              createdAt: now,
            })),
            skipDuplicates: true,
          })
        }
      })
      return NextResponse.json({ success: true, message: 'Response sent', notifiedUsers: recipientIds.length })
    }

    if (action === 'close') {
      const { ticketId } = body
      await db.helpSupportTicket.update({
        where: { id: ticketId },
        data: { status: 'RESOLVED' },
      })
      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('[HELP-TICKETS] Error:', error?.message)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
