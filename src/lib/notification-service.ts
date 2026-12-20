// Server-side notification creation. There is intentionally no public route
// that calls this: only trusted server code (already authorised for the acting
// tenant) may enqueue notifications.
//
// Guarantees: recipients must be current members of the tenant; creation is
// idempotent per (recipient, dedupeKey); text is length-bounded; links must be
// in-app relative paths.

export type NotificationInput = {
  tenantId: string
  recipientUserIds: string[]
  type: string
  title: string
  body: string
  link?: string | null
  dedupeKey: string
  ticketId?: string | null
  replyId?: string | null
}

const MAX_RECIPIENTS = 500
const TYPE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/

export function sanitizeNotificationLink(link: string | null | undefined): string | null {
  if (!link) return null
  const value = link.trim()
  // In-app paths only: no scheme, no protocol-relative URL, no backslashes.
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\r\n]/.test(value)) return null
  return value.slice(0, 300)
}

export async function createTenantNotifications(tx: any, input: NotificationInput): Promise<{ created: number; skippedRecipients: number }> {
  if (!input.tenantId) throw new Error('NOTIFICATION_TENANT_REQUIRED')
  if (!TYPE_PATTERN.test(input.type)) throw new Error('NOTIFICATION_INVALID_TYPE')
  const title = String(input.title || '').trim().slice(0, 160)
  const body = String(input.body || '').trim().slice(0, 1200)
  const dedupeKey = String(input.dedupeKey || '').trim().slice(0, 200)
  if (!title || !body || !dedupeKey) throw new Error('NOTIFICATION_CONTENT_REQUIRED')
  const requested = [...new Set((input.recipientUserIds || []).filter((id) => typeof id === 'string' && id))]
  if (requested.length === 0) return { created: 0, skippedRecipients: 0 }
  if (requested.length > MAX_RECIPIENTS) throw new Error('NOTIFICATION_TOO_MANY_RECIPIENTS')

  const members = await tx.userTenant.findMany({
    where: { tenantId: input.tenantId, userId: { in: requested }, tenant: { isDeleted: false }, user: { isActive: true, isDeleted: false } },
    select: { userId: true },
  })
  const allowed = [...new Set<string>(members.map((m: { userId: string }) => m.userId))]
  if (allowed.length === 0) return { created: 0, skippedRecipients: requested.length }

  const result = await tx.notification.createMany({
    data: allowed.map((recipientUserId) => ({
      tenantId: input.tenantId,
      recipientUserId,
      type: input.type,
      title,
      body,
      link: sanitizeNotificationLink(input.link),
      ticketId: input.ticketId ?? null,
      replyId: input.replyId ?? null,
      dedupeKey,
    })),
    skipDuplicates: true,
  })
  return { created: result.count, skippedRecipients: requested.length - allowed.length }
}
