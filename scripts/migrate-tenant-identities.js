/**
 * Tenant identity migration — idempotent startup routine.
 *
 * Runs on every container boot (see scripts/railway-start.js) and converges the
 * database toward the one-identity/one-business rule:
 *   1. Normalize stored email addresses and Indian mobile numbers.
 *   2. Migrate the legacy super-admin login (admin@bizbook.pro) onto the real
 *      inbox (pranjalgoswamighy86@gmail.com) on the primary Tahigo International
 *      tenant, merging any split memberships and demoting duplicate super-admins.
 *   3. Permanently remove the invalid test tenant cmqo65a7w0008pl01awxi050c and
 *      its dependent records, without touching any other tenant.
 *   4. Detach duplicate contact identities (keeping the canonical record) so
 *      unique indexes can be created on Tenant/User email and mobile columns.
 *   5. Create the database-level unique indexes and notify affected owners.
 *
 * Every step is safe to re-run: normalization is a no-op on canonical rows, the
 * super-admin merge is a no-op once applied, the test tenant delete only runs
 * while the row exists, index creation uses IF NOT EXISTS, and notifications use
 * a dedupe key.
 */
const { PrismaClient } = require('@prisma/client')

const PRIMARY_EMAIL = 'pranjalgoswamighy86@gmail.com'
const LEGACY_EMAIL = 'admin@bizbook.pro'
// 9101555075 is the owner's mobile number; the Tahigo International row has a
// generated id in production, so it is resolved by known id, mobile and name.
const PRIMARY_TENANT_ID = '9101555075'
const PRIMARY_MOBILE = '9101555075'
const KNOWN_PRIMARY_TENANT_ID = 'cmqo61ixf0000pl01qjwq7tz8'
const TRANSACTION_OPTIONS = { maxWait: 15000, timeout: 120000 }
const INVALID_TEST_TENANT_ID = 'cmqo65a7w0008pl01awxi050c'
const NOTIFICATION_DEDUPE_KEY = 'business-identity-uniqueness-2026-12'

function createLogger(log) {
  if (typeof log === 'function') return log
  return (message) => console.log(`[IDENTITY-MIGRATION] ${message}`)
}

function maskEmail(value) {
  if (!value || typeof value !== 'string') return '(unknown)'
  const at = value.indexOf('@')
  if (at < 1) return value
  const local = value.slice(0, at)
  return `${local.slice(0, 4)}****${value.slice(at)}`
}

async function tableExists(prisma, table) {
  const rows = await prisma.$queryRaw`SELECT to_regclass(${`public."${table}"`}) IS NOT NULL AS present`
  return Boolean(rows && rows[0] && rows[0].present)
}

async function ensureUserPhoneColumn(prisma) {
  await prisma.$executeRawUnsafe('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phone" TEXT')
}

/**
 * Canonicalize stored identities in-place. Email is trimmed and lowercased;
 * mobile numbers are reduced to the canonical 10-digit Indian form.
 */
async function normalizeStoredIdentities(tx) {
  // Values that are not a single Indian mobile (landlines, two numbers in one
  // field) are left as entered rather than mangled.
  await tx.$executeRaw`
    UPDATE "Tenant"
    SET "email" = NULLIF(LOWER(BTRIM("email")), ''),
        "phone" = CASE
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 10
            THEN regexp_replace("phone", '[^0-9]', '', 'g')
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) IN (12, 13)
            AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 2) = '91'
            THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 11
            AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 1) = '0'
            THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
          ELSE NULLIF(BTRIM("phone"), '')
        END
  `
  await tx.$executeRaw`
    UPDATE "User"
    SET "phone" = CASE
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 10
            THEN regexp_replace("phone", '[^0-9]', '', 'g')
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) IN (12, 13)
            AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 2) = '91'
            THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
          WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 11
            AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 1) = '0'
            THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
          ELSE NULLIF(BTRIM("phone"), '')
        END
  `
  // Two logins differing only by letter case keep their stored form; lowering
  // one would violate the existing unique login index.
  await tx.$executeRaw`
    UPDATE "User" u
    SET "email" = LOWER(BTRIM(u."email"))
    WHERE u."email" <> LOWER(BTRIM(u."email"))
      AND NOT EXISTS (
        SELECT 1 FROM "User" o
        WHERE o."id" <> u."id" AND LOWER(BTRIM(o."email")) = LOWER(BTRIM(u."email"))
      )
  `
}

/**
 * Production holds more than one "Tahigo International" row, so the choice
 * must be deterministic: the known ids first, then the row with the most
 * business records among those matching the owner's mobile or name and email.
 */
async function findPrimaryTenant(tx) {
  for (const id of [PRIMARY_TENANT_ID, KNOWN_PRIMARY_TENANT_ID]) {
    const byId = await tx.tenant.findUnique({ where: { id } })
    if (byId) return byId
  }
  const rows = await tx.$queryRaw`
    SELECT t."id",
      (SELECT COUNT(*) FROM "Sale" s WHERE s."tenantId" = t."id")
      + (SELECT COUNT(*) FROM "Purchase" p WHERE p."tenantId" = t."id")
      + (SELECT COUNT(*) FROM "JournalEntry" j WHERE j."tenantId" = t."id")
      + (SELECT COUNT(*) FROM "InventoryItem" i WHERE i."tenantId" = t."id") AS records
    FROM "Tenant" t
    WHERE t."id" <> ${INVALID_TEST_TENANT_ID}
      AND t."isDeleted" = false
      AND LOWER(BTRIM(t."name")) = 'tahigo international'
      AND (t."phone" = ${PRIMARY_MOBILE} OR LOWER(t."email") IN (${PRIMARY_EMAIL}, ${LEGACY_EMAIL}))
    ORDER BY records DESC, (t."phone" = ${PRIMARY_MOBILE}) DESC NULLS LAST, t."createdAt" ASC
    LIMIT 1
  `
  return rows.length ? tx.tenant.findUnique({ where: { id: rows[0].id } }) : null
}

/**
 * The owner's mobile and email belong to the primary business only, and the
 * placeholder address may not remain on any business.
 */
async function claimPrimaryContacts(tx, primaryTenant, affected, log) {
  const others = await tx.$queryRaw`
    SELECT "id", "name", "phone", "email" FROM "Tenant"
    WHERE "id" <> ${primaryTenant.id}
      AND "id" <> ${INVALID_TEST_TENANT_ID}
      AND ("phone" = ${PRIMARY_MOBILE} OR LOWER("email") IN (${PRIMARY_EMAIL}, ${LEGACY_EMAIL}))
  `
  for (const row of others) {
    await tx.tenant.update({
      where: { id: row.id },
      data: {
        ...(row.phone === PRIMARY_MOBILE ? { phone: null } : {}),
        ...([PRIMARY_EMAIL, LEGACY_EMAIL].includes((row.email || '').toLowerCase()) ? { email: null } : {}),
      },
    })
    affected.set(row.id, row.name)
    log(`Cleared the primary business contact from tenant ${row.name} (${row.id})`)
  }
  return tx.tenant.update({
    where: { id: primaryTenant.id },
    data: { email: PRIMARY_EMAIL, phone: PRIMARY_MOBILE },
  })
}

/**
 * Move the super-admin identity onto the primary tenant. If both the legacy and
 * the primary account exist, their memberships are merged onto the primary
 * account before the legacy row is removed. Other SUPER_ADMIN rows are demoted
 * so the real inbox is the sole super-admin login.
 */
async function migrateSuperAdmin(tx, affected, log) {
  let primaryTenant = await findPrimaryTenant(tx)
  const legacyUser = await tx.user.findFirst({ where: { email: { equals: LEGACY_EMAIL, mode: 'insensitive' } } })
  const primaryUser = await tx.user.findFirst({ where: { email: { equals: PRIMARY_EMAIL, mode: 'insensitive' } } })

  if (!primaryTenant) {
    if (legacyUser || primaryUser) {
      throw new Error('Cannot migrate super-admin identity: primary Tahigo International tenant is missing')
    }
    return { applied: false, reason: 'PRIMARY_TENANT_MISSING' }
  }

  let owner = primaryUser
  if (!owner && legacyUser) {
    owner = await tx.user.update({
      where: { id: legacyUser.id },
      data: { email: PRIMARY_EMAIL },
    })
    log(`Super-admin login moved from ${LEGACY_EMAIL} to ${PRIMARY_EMAIL}`)
  } else if (owner && legacyUser && owner.id !== legacyUser.id) {
    const oldMemberships = await tx.userTenant.findMany({ where: { userId: legacyUser.id } })
    for (const membership of oldMemberships) {
      const existing = await tx.userTenant.findUnique({
        where: { userId_tenantId: { userId: owner.id, tenantId: membership.tenantId } },
      })
      if (existing) {
        await tx.userTenant.update({
          where: { id: existing.id },
          data: {
            isOwner: existing.isOwner || membership.isOwner,
            role: existing.role === 'MAIN_ADMIN' || membership.role === 'MAIN_ADMIN' ? 'MAIN_ADMIN' : existing.role,
          },
        })
        await tx.userTenant.delete({ where: { id: membership.id } })
      } else {
        await tx.userTenant.update({
          where: { id: membership.id },
          data: { userId: owner.id },
        })
      }
    }
    await tx.user.delete({ where: { id: legacyUser.id } })
    log(`Merged duplicate super-admin account ${LEGACY_EMAIL} into ${PRIMARY_EMAIL}`)
  }

  primaryTenant = await claimPrimaryContacts(tx, primaryTenant, affected, log)

  if (owner) {
    // Detach the primary mobile from any other user before claiming it, so the
    // unique mobile index can never block the super-admin repair.
    await tx.$executeRaw`
      UPDATE "User" SET "phone" = NULL
      WHERE "phone" = ${PRIMARY_MOBILE} AND "id" <> ${owner.id}
    `
    // Sessions are revoked only when the account actually changes; a routine
    // restart must not sign the administrator out or undo a company switch.
    const needsRepair = Boolean(legacyUser) || owner.role !== 'SUPER_ADMIN' || owner.isDeleted ||
      owner.tenantId === INVALID_TEST_TENANT_ID || owner.email !== PRIMARY_EMAIL
    owner = await tx.user.update({
      where: { id: owner.id },
      data: {
        phone: PRIMARY_MOBILE,
        ...(needsRepair ? {
          email: PRIMARY_EMAIL,
          role: 'SUPER_ADMIN',
          tenantId: primaryTenant.id,
          isDeleted: false,
          deletedAt: null,
          sessionVersion: { increment: 1 },
        } : {}),
      },
    })
    await tx.userTenant.upsert({
      where: { userId_tenantId: { userId: owner.id, tenantId: primaryTenant.id } },
      create: { userId: owner.id, tenantId: primaryTenant.id, role: 'MAIN_ADMIN', isOwner: true },
      update: { role: 'MAIN_ADMIN', isOwner: true },
    })
  }

  await tx.user.updateMany({
    where: { role: 'SUPER_ADMIN', email: { not: PRIMARY_EMAIL } },
    data: { role: 'MAIN_ADMIN' },
  })
  await tx.userTenant.updateMany({
    where: { role: 'SUPER_ADMIN' },
    data: { role: 'MAIN_ADMIN' },
  })

  return { applied: true }
}

/**
 * Delete one tenant and every dependent row that belongs to it.
 *
 * Tenant/User relations are declared ON DELETE CASCADE, but JournalEntryLine
 * references Account with ON DELETE RESTRICT. Deleting the lines (and child
 * accounts) first keeps the cascade from deadlocking on that restriction.
 * SalaryPayment, BatchAllocation and RazorpayPaymentReceipt carry a tenantId
 * without a foreign key, so they are removed explicitly.
 */
async function deleteTenantGraph(tx, tenantId) {
  await tx.$executeRawUnsafe(
    'DELETE FROM "JournalEntryLine" WHERE "entryId" IN (SELECT "id" FROM "JournalEntry" WHERE "tenantId" = $1)',
    tenantId,
  )
  await tx.$executeRawUnsafe('DELETE FROM "Account" WHERE "tenantId" = $1 AND "parentId" IS NOT NULL', tenantId)
  await tx.$executeRawUnsafe('DELETE FROM "Account" WHERE "tenantId" = $1', tenantId)
  await tx.$executeRawUnsafe('DELETE FROM "SalaryPayment" WHERE "tenantId" = $1', tenantId)
  await tx.$executeRawUnsafe('DELETE FROM "BatchAllocation" WHERE "tenantId" = $1', tenantId)
  await tx.$executeRawUnsafe('DELETE FROM "RazorpayPaymentReceipt" WHERE "tenantId" = $1', tenantId)
  await tx.tenant.delete({ where: { id: tenantId } })
}

async function deleteInvalidTestTenant(prisma, log) {
  const invalidTenant = await prisma.tenant.findUnique({ where: { id: INVALID_TEST_TENANT_ID } })
  if (!invalidTenant) {
    return { removed: false, reason: 'ALREADY_ABSENT' }
  }

  // Never delete the row if the identifier somehow resolves to the primary
  // tenant, and never delete a tenant that still owns the super-admin identity.
  const primary = await prisma.tenant.findUnique({ where: { id: PRIMARY_TENANT_ID }, select: { id: true } })
  if (primary?.id === INVALID_TEST_TENANT_ID) {
    throw new Error('Refusing to remove the invalid test tenant because it resolves to the primary tenant')
  }
  const protectedUsers = await prisma.user.findMany({
    where: {
      tenantId: INVALID_TEST_TENANT_ID,
      OR: [
        { role: 'SUPER_ADMIN' },
        { email: { in: [PRIMARY_EMAIL, LEGACY_EMAIL], mode: 'insensitive' } },
      ],
    },
    select: { id: true, email: true, role: true },
  })
  if (protectedUsers.length) {
    throw new Error(
      `Refusing to remove the invalid test tenant while it still owns the super-admin identity: ${protectedUsers
        .map((user) => `${maskEmail(user.email)} (${user.role})`)
        .join(', ')}`,
    )
  }

  await prisma.$transaction(async (tx) => {
    // A login that also belongs to a real business moves there instead of
    // being cascade-deleted with the test tenant.
    await tx.$executeRaw`
      UPDATE "User" u SET "tenantId" = (
        SELECT ut."tenantId" FROM "UserTenant" ut
        WHERE ut."userId" = u."id" AND ut."tenantId" <> ${INVALID_TEST_TENANT_ID}
        ORDER BY ut."createdAt" ASC LIMIT 1
      )
      WHERE u."tenantId" = ${INVALID_TEST_TENANT_ID}
        AND EXISTS (
          SELECT 1 FROM "UserTenant" ut
          WHERE ut."userId" = u."id" AND ut."tenantId" <> ${INVALID_TEST_TENANT_ID}
        )
    `
    await deleteTenantGraph(tx, INVALID_TEST_TENANT_ID)
  }, TRANSACTION_OPTIONS)
  log(`Removed invalid test tenant ${INVALID_TEST_TENANT_ID} and its dependent records`)
  return { removed: true }
}

async function detachTenantContactDuplicates(tx, affected, primaryId, log) {

  async function resolveTenantColumn(column) {
    const groups = await tx.$queryRawUnsafe(`
      SELECT "${column}" AS identity, COUNT(*)::int AS records
      FROM "Tenant"
      WHERE "${column}" IS NOT NULL
      GROUP BY "${column}"
      HAVING COUNT(*) > 1
    `)
    for (const group of groups) {
      const rows = await tx.$queryRawUnsafe(`
        SELECT t."id", t."name", t."isDeleted", t."createdAt",
          (SELECT COUNT(*)::int FROM "UserTenant" ut
            WHERE ut."tenantId" = t."id" AND ut."isOwner" = true) AS owners
        FROM "Tenant" t
        WHERE t."${column}" = $1
        ORDER BY (t."id" = $2) DESC, t."isDeleted" ASC, t."createdAt" ASC, owners DESC
      `, group.identity, primaryId)
      const keeper = rows[0]
      for (const row of rows.slice(1)) {
        await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "${column}" = NULL WHERE "id" = $1`, row.id)
        affected.set(row.id, row.name)
        log(`Detached duplicate ${column} from tenant ${row.name} (${row.id}); kept on ${keeper.name} (${keeper.id})`)
      }
    }
  }

  await resolveTenantColumn('email')
  await resolveTenantColumn('phone')

  // A business contact that collides with another tenant's login identity must
  // be detached: the login identity wins because it cannot be renamed safely.
  const crossEmail = await tx.$queryRaw`
    SELECT t."id", t."name", t."email", u."id" AS "userId"
    FROM "Tenant" t
    JOIN "User" u ON LOWER(u."email") = LOWER(t."email")
    WHERE t."email" IS NOT NULL
      AND u."tenantId" <> t."id"
      AND t."id" <> ${primaryId}
      AND NOT EXISTS (
        SELECT 1 FROM "UserTenant" ut WHERE ut."userId" = u."id" AND ut."tenantId" = t."id"
      )
  `
  for (const row of crossEmail) {
    await tx.$executeRawUnsafe('UPDATE "Tenant" SET "email" = NULL WHERE "id" = $1', row.id)
    affected.set(row.id, row.name)
    log(`Detached business email used as another tenant's login from tenant ${row.name} (${row.id})`)
  }

  const crossPhone = await tx.$queryRaw`
    SELECT t."id", t."name", t."phone", u."id" AS "userId"
    FROM "Tenant" t
    JOIN "User" u ON u."phone" = t."phone"
    WHERE t."phone" IS NOT NULL
      AND u."tenantId" <> t."id"
      AND t."id" <> ${primaryId}
      AND NOT EXISTS (
        SELECT 1 FROM "UserTenant" ut WHERE ut."userId" = u."id" AND ut."tenantId" = t."id"
      )
  `
  for (const row of crossPhone) {
    await tx.$executeRawUnsafe('UPDATE "Tenant" SET "phone" = NULL WHERE "id" = $1', row.id)
    affected.set(row.id, row.name)
    log(`Detached business mobile used as another tenant's login from tenant ${row.name} (${row.id})`)
  }

  // Users are login identities. Keep the mobile on the account that owns the
  // matching tenant, then on the active/oldest account; detach the rest.
  const userPhoneGroups = await tx.$queryRaw`
    SELECT "phone" AS identity, COUNT(*)::int AS records
    FROM "User"
    WHERE "phone" IS NOT NULL
    GROUP BY "phone"
    HAVING COUNT(*) > 1
  `
  for (const group of userPhoneGroups) {
    const rows = await tx.$queryRaw`
      SELECT u."id", u."email", u."isDeleted", u."createdAt", u."tenantId",
        EXISTS (
          SELECT 1 FROM "Tenant" t
          WHERE t."id" = u."tenantId" AND t."phone" = ${group.identity}
        ) AS "ownsTenantPhone"
      FROM "User" u
      WHERE u."phone" = ${group.identity}
      ORDER BY (u."tenantId" = ${primaryId}) DESC, u."isDeleted" ASC, "ownsTenantPhone" DESC, u."createdAt" ASC
    `
    for (const row of rows.slice(1)) {
      await tx.$executeRawUnsafe('UPDATE "User" SET "phone" = NULL WHERE "id" = $1', row.id)
      log(`Detached duplicate mobile from user ${maskEmail(row.email)} (${row.id})`)
    }
  }

  return affected
}

async function createIdentityIndexes(tx) {
  const statements = [
    'CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_phone_key" ON "Tenant" ("phone")',
    'CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_email_key" ON "Tenant" ("email")',
    'CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key" ON "User" ("phone")',
    'CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User" ("email")',
  ]
  for (const statement of statements) {
    await tx.$executeRawUnsafe(statement)
  }
}

async function notifyAffectedOwners(prisma, affected, log) {
  if (!affected.size) return
  const notificationTable = await tableExists(prisma, 'Notification')
  if (!notificationTable) return

  for (const [tenantId, tenantName] of affected) {
    const owners = await prisma.userTenant.findMany({
      where: { tenantId, isOwner: true, user: { isDeleted: false } },
      select: { userId: true },
    })
    for (const owner of owners) {
      try {
        await prisma.notification.create({
          data: {
            tenantId,
            recipientUserId: owner.userId,
            type: 'SYSTEM_UPDATE',
            title: 'A duplicate contact identity was removed',
            body: `Your business "${tenantName}" shared an email address or mobile number with another business. The duplicate contact was cleared so each business keeps a unique identity. Please review your Business Details and set a distinct email address and mobile number.`,
            link: '/settings',
            dedupeKey: `identity-contact-detached-${tenantId}`,
          },
        })
      } catch (error) {
        if (error && error.code === 'P2002') continue
        throw error
      }
    }
  }
  log(`Notified owners of ${affected.size} tenant(s) whose duplicate contact was cleared`)
}

async function notifyActiveUsers(prisma, log) {
  const notificationTable = await tableExists(prisma, 'Notification')
  if (!notificationTable) return
  const activeUsers = await prisma.user.findMany({
    where: { isDeleted: false, tenant: { isDeleted: false } },
    select: { id: true, tenantId: true },
  })
  if (!activeUsers.length) return
  await prisma.notification.createMany({
    data: activeUsers.map((user) => ({
      tenantId: user.tenantId,
      recipientUserId: user.id,
      type: 'SYSTEM_UPDATE',
      title: 'Business identity updates are now protected',
      body: 'Business contact changes now keep the owner login in sync. Email addresses and mobile numbers cannot be shared by separate businesses.',
      dedupeKey: NOTIFICATION_DEDUPE_KEY,
    })),
    skipDuplicates: true,
  })
}

/**
 * Run the complete identity migration against a Prisma client.
 * Exported for integration tests; the CLI wrapper below runs it at startup.
 */
async function runTenantIdentityMigration(prisma, options = {}) {
  const log = createLogger(options.log)
  const summary = { superAdmin: null, testTenant: null, detachedTenants: 0, errors: [] }

  const userTable = await tableExists(prisma, 'User')
  if (!userTable) {
    log('User table is not present yet; first-deploy migration deferred')
    return { ...summary, applied: false, reason: 'USER_TABLE_MISSING' }
  }
  await ensureUserPhoneColumn(prisma)

  // Each phase commits independently so one unresolved data conflict cannot
  // undo the super-admin repair or the test-tenant removal. Every phase is
  // idempotent, so the next boot retries only what is still outstanding.
  const affected = new Map()
  try {
    // 1. Super-admin migration runs first so the invalid test tenant can never
    //    cascade-delete the identity it may still own.
    await prisma.$transaction(async (tx) => {
      await normalizeStoredIdentities(tx)
      summary.superAdmin = await migrateSuperAdmin(tx, affected, log)
    }, TRANSACTION_OPTIONS)
  } catch (error) {
    affected.clear() // the phase rolled back, so nothing was cleared
    summary.errors.push(`super-admin: ${error.message}`)
    log(`Super-admin phase did not complete: ${error.message}`)
  }

  try {
    // 2. Remove the explicitly identified test tenant.
    summary.testTenant = await deleteInvalidTestTenant(prisma, log)
  } catch (error) {
    summary.errors.push(`test-tenant: ${error.message}`)
    log(`Test-tenant cleanup did not complete: ${error.message}`)
  }

  try {
    // 3. Detach duplicate identities, then enforce the unique indexes.
    const detached = new Map()
    await prisma.$transaction(async (tx) => {
      const primary = await findPrimaryTenant(tx)
      await detachTenantContactDuplicates(tx, detached, primary?.id ?? PRIMARY_TENANT_ID, log)
      await createIdentityIndexes(tx)
    }, TRANSACTION_OPTIONS)
    for (const [id, name] of detached) affected.set(id, name)
    summary.detachedTenants = affected.size
  } catch (error) {
    summary.errors.push(`uniqueness: ${error.message}`)
    log(`Unique identity enforcement did not complete: ${error.message}`)
  }

  // 4. Notifications are best-effort and idempotent.
  try {
    await notifyAffectedOwners(prisma, affected, log)
    await notifyActiveUsers(prisma, log)
  } catch (error) {
    log(`Identity notifications did not complete: ${error.message}`)
  }

  if (summary.errors.length) {
    throw new Error(summary.errors.join('; '))
  }

  log('Canonical identities and super-admin account are up to date')
  return { ...summary, applied: true }
}

module.exports = {
  PRIMARY_EMAIL,
  LEGACY_EMAIL,
  PRIMARY_TENANT_ID,
  INVALID_TEST_TENANT_ID,
  KNOWN_PRIMARY_TENANT_ID,
  PRIMARY_MOBILE,
  runTenantIdentityMigration,
  deleteTenantGraph,
  normalizeStoredIdentities,
}

if (require.main === module) {
  async function main() {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for tenant identity migration')
    const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } })
    try {
      await runTenantIdentityMigration(prisma)
    } finally {
      await prisma.$disconnect()
    }
  }

  main().catch((error) => {
    console.error('[IDENTITY-MIGRATION] Failed:', error.message)
    process.exit(1)
  })
}
