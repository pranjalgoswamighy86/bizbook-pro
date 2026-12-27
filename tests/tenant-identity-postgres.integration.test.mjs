import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { PrismaClient } from '@prisma/client'

const require = createRequire(import.meta.url)
const {
  runTenantIdentityMigration,
  deleteTenantGraph,
  PRIMARY_EMAIL,
  LEGACY_EMAIL,
  PRIMARY_TENANT_ID,
  PRIMARY_MOBILE,
  INVALID_TEST_TENANT_ID,
} = require('../scripts/migrate-tenant-identities.js')

const url = process.env.BIZBOOK_TEST_DATABASE_URL
const safe = (() => {
  try {
    const u = new URL(url)
    return ['localhost', '127.0.0.1'].includes(u.hostname) && u.pathname === '/bizbook_test'
  } catch {
    return false
  }
})()

const PROD_PRIMARY = 'identity-test-primary'
const PROD_TWIN = 'identity-test-twin'
const SHARED_EMAIL = 'shared-identity@example.com'
const SHARED_PHONE = '9111111111'

async function dropUniqueIndex(prisma, table, indexName) {
  try {
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${indexName}"`)
  } catch {
    // Some generators create a unique constraint instead of a bare index.
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${indexName}"`)
  }
}

async function resetDatabase(prisma) {
  // The CI schema already carries the contact unique indexes. Drop them so the
  // test can reproduce a production database that was deployed before the
  // indexes existed (the "deferred indexes" scenario).
  await dropUniqueIndex(prisma, 'Tenant', 'Tenant_phone_key')
  await dropUniqueIndex(prisma, 'Tenant', 'Tenant_email_key')
  await dropUniqueIndex(prisma, 'User', 'User_phone_key')

  for (const tenantId of [INVALID_TEST_TENANT_ID, PRIMARY_TENANT_ID, PROD_PRIMARY, PROD_TWIN]) {
    const existing = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } })
    if (existing) {
      await prisma.$transaction((tx) => deleteTenantGraph(tx, tenantId))
    }
  }
  await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "name" IN (\'Identity Duplicate A\', \'Identity Duplicate B\')')
}

async function indexNames(prisma) {
  const rows = await prisma.$queryRaw`
    SELECT indexname FROM pg_indexes
    WHERE indexname IN ('Tenant_phone_key', 'Tenant_email_key', 'User_phone_key', 'User_email_key')
  `
  return rows.map((row) => row.indexname)
}

test('tenant identity migration converges super-admin, test tenant and contact uniqueness in real PostgreSQL', { skip: !safe ? 'Requires isolated localhost bizbook_test PostgreSQL database' : false }, async () => {
  const prisma = new PrismaClient({ datasources: { db: { url } } })
  try {
    await resetDatabase(prisma)

    // Primary tenant still carries the legacy placeholder address and phone.
    await prisma.tenant.create({
      data: {
        id: PROD_PRIMARY,
        name: 'Tahigo International',
        email: LEGACY_EMAIL,
        phone: '+91 ' + PRIMARY_MOBILE,
        plan: 'free',
      },
    })
    // An older, empty namesake holding the same mobile must not win.
    await prisma.tenant.create({
      data: { id: PROD_TWIN, name: 'Tahigo International', email: PRIMARY_EMAIL, phone: PRIMARY_MOBILE, createdAt: new Date('2020-01-01') },
    })
    await prisma.account.create({ data: { accountCode: '1000', name: 'Cash', type: 'Asset', tenantId: PROD_PRIMARY } })
    await prisma.journalEntry.create({ data: { entryDate: new Date(), description: 'real entry', tenantId: PROD_PRIMARY } })
    const legacyUser = await prisma.user.create({
      data: {
        email: LEGACY_EMAIL,
        name: 'Legacy Super Admin',
        password: 'not-a-real-hash',
        role: 'SUPER_ADMIN',
        tenantId: PROD_PRIMARY,
      },
    })
    await prisma.userTenant.create({
      data: { userId: legacyUser.id, tenantId: PROD_PRIMARY, role: 'MAIN_ADMIN', isOwner: true },
    })

    // Invalid test tenant duplicates both contact identities and owns ledger rows
    // (the JournalEntryLine -> Account RESTRICT path).
    await prisma.tenant.create({
      data: {
        id: INVALID_TEST_TENANT_ID,
        name: 'Invalid Test Tenant',
        email: LEGACY_EMAIL,
        phone: PRIMARY_MOBILE,
      },
    })
    await prisma.user.create({
      data: {
        email: 'invalid-test-user@example.com',
        name: 'Invalid Test User',
        password: 'not-a-real-hash',
        role: 'DATA_ENTRY',
        tenantId: INVALID_TEST_TENANT_ID,
      },
    })
    const account = await prisma.account.create({
      data: { accountCode: '1000', name: 'Cash', type: 'Asset', tenantId: INVALID_TEST_TENANT_ID },
    })
    const entry = await prisma.journalEntry.create({
      data: { entryDate: new Date(), description: 'test entry', tenantId: INVALID_TEST_TENANT_ID },
    })
    await prisma.journalEntryLine.create({
      data: { entryId: entry.id, accountId: account.id, debit: 100, credit: 0 },
    })

    // Duplicate contact identities across two more tenants.
    const dupA = await prisma.tenant.create({
      data: { name: 'Identity Duplicate A', email: SHARED_EMAIL, phone: '9123456780' },
    })
    const dupB = await prisma.tenant.create({
      data: { name: 'Identity Duplicate B', email: 'SHARED-IDENTITY@example.com', phone: '+91 9123456780' },
    })
    const sharedUserA = await prisma.user.create({
      data: {
        email: 'shared-user-a@example.com',
        name: 'Shared User A',
        password: 'not-a-real-hash',
        role: 'DATA_ENTRY',
        phone: SHARED_PHONE,
        tenantId: dupA.id,
      },
    })
    const sharedUserB = await prisma.user.create({
      data: {
        email: 'shared-user-b@example.com',
        name: 'Shared User B',
        password: 'not-a-real-hash',
        role: 'DATA_ENTRY',
        phone: SHARED_PHONE,
        tenantId: dupB.id,
      },
    })

    const result = await runTenantIdentityMigration(prisma, { log: () => {} })

    // a) The real inbox is the sole super-admin login; the placeholder is gone.
    assert.equal(await prisma.user.findUnique({ where: { email: LEGACY_EMAIL } }), null)
    const superAdmin = await prisma.user.findUnique({ where: { email: PRIMARY_EMAIL } })
    assert.ok(superAdmin, 'super-admin account must exist on the real inbox')
    assert.equal(superAdmin.role, 'SUPER_ADMIN')
    assert.equal(superAdmin.tenantId, PROD_PRIMARY)
    assert.equal(superAdmin.phone, PRIMARY_MOBILE)
    assert.equal(
      await prisma.userTenant.count({
        where: { userId: superAdmin.id, tenantId: PROD_PRIMARY, isOwner: true, role: 'MAIN_ADMIN' },
      }),
      1,
    )
    assert.equal(await prisma.user.count({ where: { role: 'SUPER_ADMIN' } }), 1)

    // b) The invalid test tenant and its dependents are permanently gone, while
    //    the primary tenant is preserved with the real business email.
    assert.equal(await prisma.tenant.findUnique({ where: { id: INVALID_TEST_TENANT_ID } }), null)
    assert.equal(await prisma.journalEntry.count({ where: { tenantId: INVALID_TEST_TENANT_ID } }), 0)
    assert.equal(await prisma.journalEntryLine.count({ where: { entryId: entry.id } }), 0)
    assert.equal(await prisma.account.count({ where: { tenantId: INVALID_TEST_TENANT_ID } }), 0)
    assert.equal(await prisma.user.count({ where: { tenantId: INVALID_TEST_TENANT_ID } }), 0)
    const primaryTenant = await prisma.tenant.findUnique({ where: { id: PROD_PRIMARY } })
    assert.ok(primaryTenant, 'primary tenant must be preserved')
    assert.equal(primaryTenant.email, PRIMARY_EMAIL)
    assert.equal(primaryTenant.name, 'Tahigo International')
    assert.equal(primaryTenant.phone, PRIMARY_MOBILE)
    assert.equal(await prisma.journalEntry.count({ where: { tenantId: PROD_PRIMARY } }), 1)
    const twin = await prisma.tenant.findUnique({ where: { id: PROD_TWIN } })
    assert.deepEqual([twin.email, twin.phone], [null, null])

    // c) Duplicate contacts are detached deterministically and the unique
    //    indexes are created at the database level.
    const duplicateTenants = await prisma.tenant.findMany({
      where: { name: { in: ['Identity Duplicate A', 'Identity Duplicate B'] } },
      orderBy: { createdAt: 'asc' },
    })
    assert.equal(duplicateTenants.length, 2)
    assert.equal(duplicateTenants.filter((tenant) => tenant.email === SHARED_EMAIL).length, 1)
    assert.equal(duplicateTenants.filter((tenant) => tenant.phone === '9123456780').length, 1)
    const refreshedSharedA = await prisma.user.findUnique({ where: { id: sharedUserA.id } })
    const refreshedSharedB = await prisma.user.findUnique({ where: { id: sharedUserB.id } })
    assert.equal([refreshedSharedA.phone, refreshedSharedB.phone].filter(Boolean).length, 1)
    assert.deepEqual((await indexNames(prisma)).sort(), ['Tenant_email_key', 'Tenant_phone_key', 'User_email_key', 'User_phone_key'])

    // Attempting to create a second tenant (or login) with an existing mobile or
    // email is rejected by the database itself.
    await assert.rejects(
      prisma.tenant.create({ data: { name: 'Second Tenant', phone: PRIMARY_MOBILE } }),
      /Unique constraint failed/,
    )
    await assert.rejects(
      prisma.tenant.create({ data: { name: 'Second Tenant', email: PRIMARY_EMAIL } }),
      /Unique constraint failed/,
    )
    await assert.rejects(
      prisma.user.create({
        data: {
          email: 'another-login@example.com',
          name: 'Another Login',
          password: 'not-a-real-hash',
          phone: PRIMARY_MOBILE,
          tenantId: PROD_PRIMARY,
        },
      }),
      /Unique constraint failed/,
    )

    // Re-running the migration is a no-op and stays green.
    const version = (await prisma.user.findUnique({ where: { email: PRIMARY_EMAIL } })).sessionVersion
    const secondRun = await runTenantIdentityMigration(prisma, { log: () => {} })
    assert.equal((await prisma.user.findUnique({ where: { email: PRIMARY_EMAIL } })).sessionVersion, version)
    assert.equal(secondRun.applied, true)
    assert.equal(await prisma.tenant.findUnique({ where: { id: INVALID_TEST_TENANT_ID } }), null)
    assert.equal((await indexNames(prisma)).length, 4)
    assert.equal(result.applied, true)
  } finally {
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "name" IN (\'Identity Duplicate A\', \'Identity Duplicate B\')')
    for (const tenantId of [INVALID_TEST_TENANT_ID, PRIMARY_TENANT_ID, PROD_PRIMARY, PROD_TWIN]) {
      const existing = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } })
      if (existing) {
        await prisma.$transaction((tx) => deleteTenantGraph(tx, tenantId))
      }
    }
    // Restore the unique contact indexes for the rest of the suite.
    try {
      await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_phone_key" ON "Tenant" ("phone")')
      await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_email_key" ON "Tenant" ("email")')
      await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key" ON "User" ("phone")')
    } catch {
      // Best-effort restoration: another parallel test may still hold duplicate
      // fixture rows. The migration recreates the indexes on the next run.
    }
    await prisma.$disconnect()
  }
})
