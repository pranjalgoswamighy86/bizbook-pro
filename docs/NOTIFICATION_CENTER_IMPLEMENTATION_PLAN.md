# BizBook Pro Notification Center — Architecture & Implementation Plan

Status: design baseline, pending code implementation. This document is based on the existing Next.js app, Prisma/PostgreSQL, Railway production deployment, and current Help & Support ticket system.

## Goals

1. Users receive durable alerts when Super Admin/support replies to their tickets.
2. A notification inbox preserves past and present support replies and announcements; a transient toast alone is insufficient.
3. Notifications cover releases, new features, maintenance/system announcements, and other operator notices.
4. Users can see relevant notifications from their authenticated account and, for tenant/company-wide support replies and announcements, all authorized accounts in that tenant.
5. Delivery is reliable, tenant-safe, auditable, accessible, and resilient to browser/app reloads or missed polling windows.

## Current system findings

- Help & Support AI chat creates `HelpSupportTicket` records in `src/app/api/help-chat/route.ts`.
- Ticket model currently stores one `adminResponse`, `adminRespondedBy`, and `adminRespondedAt` value; replies overwrite history rather than retaining a full conversation thread.
- Super Admin replies are handled in `src/app/api/help-tickets/route.ts` (`respond` action), and ticket management UI is `src/components/modules/help-support-management.tsx`.
- Ticket rows currently include `userId` and `userEmail`, but no explicit `tenantId`; company scope must be resolved from the authenticated ticket owner/membership server-side and backfilled/validated before tenant-wide delivery.
- App uses Next.js API routes, Prisma/PostgreSQL, `authFetch`, system-admin allowlist, Railway service. No dedicated notification inbox or notifications API was identified in repository search.
- Existing response-only ticket storage is legacy data and must remain readable during migration.

## Proposed architecture

### 1) Durable PostgreSQL notification inbox (source of truth)

Use PostgreSQL as the durable inbox and delivery ledger. Notifications remain available after reload, logout/login, missed alerts, or app restart. Do not depend on browser push, WebSocket state, in-memory queues, or toasts as the sole delivery mechanism.

Proposed models (final names/schema to be aligned with repo Prisma conventions):

- `SupportTicketReply`: ticketId, authorType (USER/AI/SUPPORT/SUPER_ADMIN), authorId, body, createdAt; append-only history. Legacy ticket fields remain populated for compatibility until old consumers are migrated.
- `Notification`: recipientUserId, tenantId (nullable for platform-wide notices), type (SUPPORT_REPLY, RELEASE, FEATURE, SYSTEM, SECURITY, MAINTENANCE), title, body/summary, target link, metadata JSON validated server-side, source id, dedupe key, createdAt, archivedAt.
- `NotificationRead` or per-recipient read fields: unique notification/user read receipt. For tenant-wide notifications, each user's read state is independent; never use a single tenant-level read flag.
- `Announcement`: published status, author, category, release/version, title/body, audience (ALL, TENANT, ROLE or targeted), publishAt, expireAt, dedupe/release key, createdAt. Publishing fans out notifications idempotently and is audited.

Use indexed recipient/time, unread/read, tenant, type, and dedupe-key columns. Use unique constraints for reply-notification idempotency and announcement/release dedupe. Pagination uses cursor/keyset, bounded page size, newest first.

### 2) Support replies & company visibility

- Support staff reply action writes the reply history and notification recipients within one database transaction.
- Resolve ticket owner and tenant scope from persisted user/ticket relationships, not client-supplied tenant IDs.
- For company-wide visibility, notify every active, non-deleted user who belongs to the ticket owner's tenant, including multi-tenant memberships from `UserTenant`; exclude disabled/deleted accounts. The support ticket is still tied to its owner and reply history, but notification is visible to authorized company accounts.
- Avoid leaking ticket details to unrelated tenants or unrelated users. Inbox APIs authorize each notification against recipient/user and tenant membership at read time as a defense-in-depth check.
- Preserve old `adminResponse` fields for migration/legacy UI. When old ticket rows have an admin response but no reply-history record, render a legacy response entry; do not lose or fabricate timestamps/authors.
- Support multiple replies and ticket status changes; response history must be immutable append-only.

### 3) Release, feature and system announcements

- Super Admin-only publishing UI/API. Include release version, release notes, feature notices, security/maintenance notice, optional link, publish time and expiry.
- Targeting options: all active users, tenant(s), or role(s), with explicit authorization and preview of recipient counts before publish.
- Publish idempotently with stable release/announcement key to prevent duplicate notices on deploy retries.
- Build an update manifest from app version/release metadata. A deploy itself must not create duplicate notification records. Release pipeline may create a candidate announcement artifact; publishing is an explicit audited operation or a controlled release workflow.
- For urgent security/maintenance notices, support priority/expiry and acknowledgement tracking as a separate receipt field if needed.

### 4) Delivery UX

- Global notification bell in authenticated app shell/sidebar/top bar, visible across modules and roles.
- Unread badge (cap visual count at 99+), accessible labels, keyboard navigation, contrast and screen-reader semantics.
- Inbox drawer or full page with tabs/filters: All, Support Replies, Updates/Features, System/Maintenance; unread filter, read/unread, archive, timestamps, pagination.
- Support reply notification opens ticket/thread and Help & Support. Announcement notification opens release notes/details.
- Keep all notifications in history; archiving hides from default list but does not delete audit history.
- Provide clear in-app feedback for publish/send and failures; notification content should not contain secrets or financial/GST transaction data.

### 5) Realtime behavior and Railway

Phase 1 realtime: authenticated polling every 20–30 seconds while the app is visible; refresh on tab focus/visibility change and after relevant support/chat actions. Stop or slow polling when hidden. API returns unread count and bounded newest notifications. This works across Railway replicas and restarts without shared memory.

Later optional: SSE/WebSocket only if product scale requires it. Railway app replicas need shared broker (Redis or another pub/sub) for broadcast; do not implement replica-local event state as if it were cluster-wide. PostgreSQL remains durable source-of-truth, and reconnects must fetch missed notifications.

Railway deployment:
- No additional service required for polling-based v1; app and Postgres already exist.
- Use existing app deployment and PostgreSQL, with schema migration/backfill applied via the repository's approved database schema workflow.
- Add health/metrics for notification API errors, fanout duration, recipient counts, dedupe conflicts, unread query latency, polling request volume.
- If email is enabled later, use existing mail provider integration/config, retry queue, rate limits, unsubscribe/notification preference policy where applicable. Do not make email or push a prerequisite for inbox persistence.
- Avoid unbounded polling, fanout loops, or transaction-heavy bulk publishing; batch recipient inserts and paginate large audiences.

## API outline (to implement)

- `GET /api/notifications?cursor=...&limit=...`: authenticated user's own notifications and authorized tenant/platform-targeted notifications; unread count.
- `POST /api/notifications/read`: mark one or selected notification read; validates recipient/audience.
- `POST /api/notifications/read-all`: mark current user's visible notifications read.
- `POST /api/notifications/archive`: archive owned/visible notification(s), no hard deletion.
- `GET /api/help-tickets?...`: current user can see own tickets and authorized tenant notification-linked replies; Super Admin view remains server-authorized.
- `POST /api/help-tickets` respond/reopen/close: Super Admin allowlist check, append reply history, transactional notification fanout, audit.
- `POST /api/admin/announcements`: Super Admin only, validates audience and content, previews/counts before publish, idempotent publishing.
- `GET /api/announcements`: current user sees published notices within audience/time window.

All endpoints use existing auth middleware, tenant membership checks, persistent rate limiting, input validation, bounded result sizes, and safe errors. Never trust recipient, tenant, role, or Super Admin flags from request payload.

## Security & privacy

- Tenant/company scope derived server-side from authenticated user and persisted memberships.
- Super Admin actions use the established `isSystemAdminEmail` allowlist/auth helper.
- No user can enumerate notifications or mark another user's personal notifications read.
- Tenant-wide notifications may be shared but per-user read receipts stay private.
- Validate links (same-app paths or allowlisted HTTPS), sanitize/render announcement content safely.
- Avoid putting full private ticket messages in push/email previews; use concise summaries and link to authenticated inbox.
- Audit announcement publishing, support replies, targeting, and sensitive system notices.
- Rate limit list/read/write endpoints; use cursor pagination; idempotency keys for writes.
- Include notification models in backup/restore policy with correct user/tenant ownership; backups and restore must not cross tenants.

## Rollout and migration plan

**Phase 0 — design and schema review:** document current support ticket model/API/UI, migration/backfill strategy, tenant membership resolver, release/version source.

**Phase 1 — durable reply history + notification data:** add Prisma models/indexes; migration/backfill legacy admin responses without changing existing ticket records; transactional reply history and notification creation; idempotency and tests.

**Phase 2 — inbox APIs:** user-scoped list, unread count, read receipts, mark all read, archive, cursor pagination; tenant and cross-account authorization tests.

**Phase 3 — UI:** global bell/badge, accessible inbox, support thread view, all-user tenant visibility, update announcements.

**Phase 4 — release announcements/admin controls:** announcement editor, recipient preview, publish scheduling/expiry, release-key dedupe, audit.

**Phase 5 — monitoring/optional channels:** notification metrics, failure alerts, email opt-in, later Redis-backed SSE/WebSocket if load warrants.

## Test/acceptance checklist

- Super Admin reply creates immutable reply and notifications atomically; failure rolls back both.
- A ticket owner and active authorized tenant members see the reply; other tenant users do not.
- Both separate login identities for one company receive authorized tenant-wide notices, without merging identities or companies.
- Disabled/deleted user memberships do not receive new notifications; access is revoked when membership changes.
- No personal notification can be read/marked by another user; tenant notifications have independent per-user read receipts.
- Announcements target ALL/TENANT/ROLE correctly and cannot be published by ordinary users.
- Repeated publish/retry does not duplicate release notices.
- Legacy tickets with `adminResponse` remain visible with compatibility handling.
- Pagination, unread count, archive, focus/visibility polling and rate limits tested.
- No tenant data in shared release-announcement payloads; no notification route uses client-provided tenant authority.
- Full build, Prisma schema/client, type check, unit/security tests and changed-file lint pass.
- Staging deployment verified before production rollout; no live GST/payment transactions.

## Known implementation blocker

Railway's application agent currently reports the external agent dashboard must be enabled before code runs can be started. Repository editing/CI implementation needs an available code agent or local GitHub editing workflow; this design branch does not alter production services, variables, database records, or deployment.
