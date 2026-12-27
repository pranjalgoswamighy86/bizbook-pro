const { PrismaClient } = require('@prisma/client')

const PRIMARY_EMAIL = 'pranjalgoswamighy86@gmail.com'
const LEGACY_EMAIL = 'admin@bizbook.pro'
const PRIMARY_TENANT_ID = '9101555075'
const INVALID_TEST_TENANT_ID = 'cmqo65a7w0008pl01awxi050c'

async function findPrimaryTenant(prisma) {
  const byId = await prisma.tenant.findUnique({ where: { id: PRIMARY_TENANT_ID } })
  if (byId) return byId
  return prisma.tenant.findFirst({
    where: {
      name: { equals: 'Tahigo International', mode: 'insensitive' },
      email: { in: [PRIMARY_EMAIL, LEGACY_EMAIL] },
    },
  })
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for tenant identity migration')
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } })

  try {
    const [{ userTable }] = await prisma.$queryRaw`SELECT to_regclass('public."User"') IS NOT NULL AS "userTable"`
    if (!userTable) {
      console.log('[IDENTITY-MIGRATION] User table is not present yet; first-deploy migration deferred')
      return
    }
    await prisma.$executeRawUnsafe('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phone" TEXT')

    const invalidTenant = await prisma.tenant.findUnique({ where: { id: INVALID_TEST_TENANT_ID } })
    if (invalidTenant) {
      const primary = await prisma.tenant.findUnique({ where: { id: PRIMARY_TENANT_ID }, select: { id: true } })
      if (primary?.id === INVALID_TEST_TENANT_ID) {
        throw new Error('Refusing to remove the invalid test tenant because it resolves to the primary tenant')
      }
      await prisma.tenant.delete({ where: { id: INVALID_TEST_TENANT_ID } })
      console.log(`[IDENTITY-MIGRATION] Removed invalid test tenant ${INVALID_TEST_TENANT_ID}`)
    }

    await prisma.$transaction(async (tx) => {
      const primaryTenant = await findPrimaryTenant(tx)
      const legacyUser = await tx.user.findFirst({ where: { email: { equals: LEGACY_EMAIL, mode: 'insensitive' } } })
      const primaryUser = await tx.user.findFirst({ where: { email: { equals: PRIMARY_EMAIL, mode: 'insensitive' } } })

      if ((legacyUser || primaryUser) && !primaryTenant) {
        throw new Error('Cannot migrate super-admin identity: primary Tahigo International tenant is missing')
      }

      if (primaryTenant && (legacyUser || primaryUser)) {
        let owner = primaryUser
        if (!owner && legacyUser) {
          owner = await tx.user.update({
            where: { id: legacyUser.id },
            data: { email: PRIMARY_EMAIL },
          })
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
        }

        if (owner) {
          owner = await tx.user.update({
            where: { id: owner.id },
            data: {
              email: PRIMARY_EMAIL,
              role: 'SUPER_ADMIN',
              tenantId: primaryTenant.id,
              phone: primaryTenant.phone,
              isDeleted: false,
              deletedAt: null,
              sessionVersion: { increment: 1 },
            },
          })
          await tx.userTenant.upsert({
            where: { userId_tenantId: { userId: owner.id, tenantId: primaryTenant.id } },
            create: { userId: owner.id, tenantId: primaryTenant.id, role: 'MAIN_ADMIN', isOwner: true },
            update: { role: 'MAIN_ADMIN', isOwner: true },
          })
        }
      }
      if (primaryTenant) {
        await tx.tenant.update({
          where: { id: primaryTenant.id },
          data: { email: PRIMARY_EMAIL },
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

      await tx.$executeRaw`
        UPDATE "Tenant"
        SET "email" = NULLIF(LOWER(BTRIM("email")), ''),
            "phone" = CASE
              WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) IN (12, 13)
                AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 2) = '91'
                THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
              WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 11
                AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 1) = '0'
                THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
              ELSE NULLIF(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), '')
            END
      `
      await tx.$executeRaw`
        UPDATE "User"
        SET "email" = LOWER(BTRIM("email")),
            "phone" = CASE
              WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) IN (12, 13)
                AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 2) = '91'
                THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
              WHEN LENGTH(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g')) = 11
                AND LEFT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 1) = '0'
                THEN RIGHT(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)
              ELSE NULLIF(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), '')
            END
      `

      const collisions = await tx.$queryRaw`
        SELECT entity, identity, COUNT(*)::int AS records FROM (
          SELECT 'Tenant email' AS entity, "email" AS identity FROM "Tenant" WHERE "email" IS NOT NULL
          UNION ALL
          SELECT 'Tenant mobile', "phone" FROM "Tenant" WHERE "phone" IS NOT NULL
          UNION ALL
          SELECT 'User email', "email" FROM "User" WHERE "email" <> ''
          UNION ALL
          SELECT 'User mobile', "phone" FROM "User" WHERE "phone" IS NOT NULL
        ) identities
        GROUP BY entity, identity
        HAVING COUNT(*) > 1
        LIMIT 10
      `
      const crossTenantCollisions = await tx.$queryRaw`
        SELECT 'Cross-tenant email' AS entity, t."email" AS identity, COUNT(*)::int AS records
        FROM "Tenant" t
        JOIN "User" u ON LOWER(u."email") = LOWER(t."email")
        WHERE t."email" IS NOT NULL
          AND u."tenantId" <> t."id"
          AND NOT EXISTS (
            SELECT 1 FROM "UserTenant" ut WHERE ut."userId" = u."id" AND ut."tenantId" = t."id"
          )
        GROUP BY t."email"
        UNION ALL
        SELECT 'Cross-tenant mobile', t."phone", COUNT(*)::int
        FROM "Tenant" t
        JOIN "User" u ON u."phone" = t."phone"
        WHERE t."phone" IS NOT NULL
          AND u."tenantId" <> t."id"
          AND NOT EXISTS (
            SELECT 1 FROM "UserTenant" ut WHERE ut."userId" = u."id" AND ut."tenantId" = t."id"
          )
        GROUP BY t."phone"
        LIMIT 10
      `
      const allCollisions = [...collisions, ...crossTenantCollisions]
      if (allCollisions.length) {
        const descriptions = allCollisions.map(({ entity, records }) => `${entity} (${records} conflicting records)`).join(', ')
        throw new Error(`Identity migration found duplicate records that require a reviewed merge before unique indexes can be applied: ${descriptions}`)
      }
    })

    const [{ notificationTable }] = await prisma.$queryRaw`
      SELECT to_regclass('public."Notification"') IS NOT NULL AS "notificationTable"
    `
    if (notificationTable) {
      const activeUsers = await prisma.user.findMany({
        where: { isDeleted: false, tenant: { isDeleted: false } },
        select: { id: true, tenantId: true },
      })
      if (activeUsers.length) {
        await prisma.notification.createMany({
          data: activeUsers.map((user) => ({
            tenantId: user.tenantId,
            recipientUserId: user.id,
            type: 'SYSTEM_UPDATE',
            title: 'Business identity updates are now protected',
            body: 'Business contact changes now keep the owner login in sync. Email addresses and mobile numbers cannot be shared by separate businesses.',
            dedupeKey: 'business-identity-uniqueness-2026-12',
          })),
          skipDuplicates: true,
        })
      }
    }

    console.log('[IDENTITY-MIGRATION] Canonical identities and super-admin account are up to date')
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error('[IDENTITY-MIGRATION] Failed:', error.message)
  process.exit(1)
})
