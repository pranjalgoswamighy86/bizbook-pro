/**
 * Read-only dependency inventory for the two Tahigo tenant records.
 *
 * SAFETY: refuses to run unless explicitly pointed at an isolated, restored
 * database. Also rejects common Railway production hostnames. Every query is
 * executed in one PostgreSQL READ ONLY transaction. This script has no writes.
 *
 * Usage:
 *   BIZBOOK_TAHIGO_AUDIT_TARGET=isolated-restored-copy \
 *   DATABASE_URL=<isolated-restored-db-url> \
 *   node scripts/audit-tahigo-tenant-dependency-graph.mjs
 */
import { PrismaClient } from '@prisma/client'
import { buildTenantAttributionSql, describeForeignKeyPath, enumerateForeignKeyPaths, groupForeignKeyRows } from './tahigo-tenant-attribution.mjs'

const TARGET = process.env.BIZBOOK_TAHIGO_AUDIT_TARGET
const databaseUrl = process.env.DATABASE_URL || ''
const expectedHost = (process.env.BIZBOOK_TAHIGO_AUDIT_EXPECTED_HOST || '').trim().toLowerCase()
const CANONICAL_ID = 'cmqo61ixf0000pl01qjwq7tz8'
const DUPLICATE_ID = 'cmqo65a7w0008pl01awxi050c'

function assertSafeTarget() {
  if (TARGET !== 'isolated-restored-copy') {
    throw new Error('Refusing to run: set BIZBOOK_TAHIGO_AUDIT_TARGET=isolated-restored-copy only for a restored isolated database.')
  }
  let parsed
  try { parsed = new URL(databaseUrl) } catch {
    throw new Error('Refusing to run: DATABASE_URL is missing or invalid.')
  }
  const host = parsed.hostname.toLowerCase()
  if (!expectedHost || host !== expectedHost) {
    throw new Error('Refusing to run: set BIZBOOK_TAHIGO_AUDIT_EXPECTED_HOST to the exact isolated database hostname; it must match DATABASE_URL.')
  }
  if (
    host.endsWith('.railway.internal') ||
    host.endsWith('.proxy.rlwy.net') ||
    host.endsWith('.railway.app') ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1'
  ) {
    throw new Error('Refusing to run against local or common Railway hosts. Use a separately restored, isolated database endpoint.')
  }
}

function quoteIdent(value) {
  return '"' + String(value).replaceAll('"', '""') + '"'
}

const prisma = new PrismaClient()

async function main() {
  assertSafeTarget()
  const report = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')

    const tenants = await tx.$queryRaw`
      SELECT id, name, email, "isDeleted", "createdAt"
      FROM "Tenant"
      WHERE id IN (${CANONICAL_ID}, ${DUPLICATE_ID})
      ORDER BY id
    `
    const users = await tx.$queryRaw`
      SELECT id, email, "tenantId", role, "isActive", "isDeleted", "sessionVersion"
      FROM "User"
      WHERE lower(email) IN ('admin@bizbook.pro', 'pranjalgoswamighy86@gmail.com')
      ORDER BY lower(email)
    `
    const memberships = await tx.$queryRaw`
      SELECT ut.id, ut."userId", ut."tenantId", ut.role, ut."isOwner",
             u.email, ut."maxSecondsPerMonth", ut."limitSetBy"
      FROM "UserTenant" ut
      LEFT JOIN "User" u ON u.id = ut."userId"
      WHERE ut."tenantId" IN (${CANONICAL_ID}, ${DUPLICATE_ID})
         OR lower(u.email) IN ('admin@bizbook.pro', 'pranjalgoswamighy86@gmail.com')
      ORDER BY lower(u.email), ut."tenantId"
    `

    // Count every direct tenantId owner column, including non-Prisma/legacy tables.
    const tenantColumns = await tx.$queryRaw`
      SELECT table_schema, table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenantId'
      ORDER BY table_name
    `
    const directCounts = []
    for (const col of tenantColumns) {
      const table = quoteIdent(col.table_name)
      const column = quoteIdent(col.column_name)
      const canonicalRows = await tx.$queryRawUnsafe(
        `SELECT COUNT(*)::bigint AS count FROM public.${table} WHERE ${column} = $1`, CANONICAL_ID)
      const duplicateRows = await tx.$queryRawUnsafe(
        `SELECT COUNT(*)::bigint AS count FROM public.${table} WHERE ${column} = $1`, DUPLICATE_ID)
      directCounts.push({
        table: col.table_name,
        canonicalCount: Number(canonicalRows[0]?.count ?? 0),
        duplicateCount: Number(duplicateRows[0]?.count ?? 0),
      })
    }

    // Collect complete FK constraints (including composite keys) and attribute
    // every indirect descendant row to each exact Tenant via joined FK paths.
    const foreignKeyRows = await tx.$queryRaw`
      SELECT tc.table_schema AS child_schema, tc.table_name AS child_table,
             kcu.column_name AS child_column, kcu.ordinal_position,
             tc.constraint_name, ccu.table_schema AS parent_schema,
             ccu.table_name AS parent_table, ccu.column_name AS parent_column,
             rc.delete_rule
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
      JOIN information_schema.referential_constraints rc
        ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public' AND ccu.table_schema = 'public'
      ORDER BY tc.table_name, tc.constraint_name, kcu.ordinal_position
    `
    const foreignKeys = groupForeignKeyRows(foreignKeyRows)
    const { pathsByTable, truncatedTables, totalPaths } = enumerateForeignKeyPaths(foreignKeys, 'Tenant')
    const descendants = new Set(['Tenant', ...pathsByTable.keys()])
    const graph = foreignKeys.filter(fk => descendants.has(fk.parentTable) || descendants.has(fk.childTable))

    const primaryKeyRows = await tx.$queryRaw`
      SELECT tc.table_name, kcu.column_name, kcu.ordinal_position
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'
      ORDER BY tc.table_name, kcu.ordinal_position
    `
    const primaryKeysByTable = new Map()
    for (const row of primaryKeyRows) {
      const columns = primaryKeysByTable.get(row.table_name) || []
      columns.push(row.column_name)
      primaryKeysByTable.set(row.table_name, columns)
    }

    const tenantAttributedDescendantCounts = []
    for (const tableName of [...pathsByTable.keys()].sort()) {
      const paths = pathsByTable.get(tableName) || []
      const primaryKeyColumns = primaryKeysByTable.get(tableName) || []
      const attributionSql = buildTenantAttributionSql(tableName, primaryKeyColumns, paths)
      const rows = await tx.$queryRawUnsafe(attributionSql, CANONICAL_ID, DUPLICATE_ID)
      const counts = new Map(rows.map(row => [row.tenant_id, Number(row.count ?? 0)]))
      const totalRows = await tx.$queryRawUnsafe(`SELECT COUNT(*)::bigint AS count FROM public.${quoteIdent(tableName)}`)
      tenantAttributedDescendantCounts.push({
        table: tableName, primaryKeyColumns,
        totalRowsInSnapshot: Number(totalRows[0]?.count ?? 0),
        canonicalCount: counts.get(CANONICAL_ID) || 0,
        duplicateCount: counts.get(DUPLICATE_ID) || 0,
        paths: paths.map(describeForeignKeyPath),
        pathCoverageTruncated: truncatedTables.includes(tableName),
      })
    }
    // Subscription balances are pooled across all owner companies for a user.
    // Report each target identity's owner memberships and ledger separately;
    // this inventory never consolidates, copies, or changes balances.
    const walletOwnerMemberships = await tx.$queryRaw`
      SELECT ut.id AS "membershipId", ut."userId", lower(u.email) AS email,
             ut."tenantId", t.name AS "tenantName", ut.role, ut."isOwner",
             s.id AS "subscriptionId", s."planName", s."planHours",
             s."totalSeconds", s."remainingSeconds", s.status AS "subscriptionStatus",
             s."isFreeTier", s."freeTierHours", s."startDate", s."endDate",
             s."createdAt" AS "subscriptionCreatedAt",
             (SELECT COUNT(*)::int FROM "Recharge" r WHERE r."subscriptionId" = s.id) AS "rechargeCount",
             (SELECT COALESCE(SUM(r."totalSeconds"), 0)::bigint FROM "Recharge" r
               WHERE r."subscriptionId" = s.id AND r.status = 'COMPLETED') AS "completedRechargeSeconds",
             (SELECT COUNT(*)::int FROM "UsageLog" ul WHERE ul."subscriptionId" = s.id) AS "usageLogCount",
             (SELECT COALESCE(SUM(ul."secondsUsed"), 0)::bigint FROM "UsageLog" ul
               WHERE ul."subscriptionId" = s.id) AS "secondsUsed"
      FROM "UserTenant" ut
      JOIN "User" u ON u.id = ut."userId"
      LEFT JOIN "Tenant" t ON t.id = ut."tenantId"
      LEFT JOIN "Subscription" s ON s."tenantId" = ut."tenantId"
      WHERE lower(u.email) IN ('admin@bizbook.pro', 'pranjalgoswamighy86@gmail.com')
        AND ut.role = 'MAIN_ADMIN' AND ut."isOwner" = true
      ORDER BY lower(u.email), ut."tenantId"
    `
    const walletLedgerInventory = walletOwnerMemberships.map(row => ({
      ...row,
      totalSeconds: row.totalSeconds == null ? null : Number(row.totalSeconds),
      remainingSeconds: row.remainingSeconds == null ? null : Number(row.remainingSeconds),
      rechargeCount: Number(row.rechargeCount ?? 0),
      completedRechargeSeconds: Number(row.completedRechargeSeconds ?? 0),
      usageLogCount: Number(row.usageLogCount ?? 0),
      secondsUsed: Number(row.secondsUsed ?? 0),
    }))
    // Locate likely uploaded-file/object-storage references for manual review.
    const storageColumns = await tx.$queryRaw`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          column_name ILIKE '%file%' OR column_name ILIKE '%path%'
          OR column_name ILIKE '%url%' OR column_name ILIKE '%storage%'
          OR column_name ILIKE '%object%' OR column_name ILIKE '%logo%'
          OR column_name ILIKE '%image%' OR column_name ILIKE '%screenshot%'
        )
      ORDER BY table_name, column_name
    `

    const foundTenantIds = new Set(tenants.map(t => t.id))
    const foundEmails = new Set(users.map(u => String(u.email).toLowerCase()))
    const identityChecks = {
      canonicalTenantFound: foundTenantIds.has(CANONICAL_ID),
      duplicateTenantFound: foundTenantIds.has(DUPLICATE_ID),
      originalLoginFound: foundEmails.has('admin@bizbook.pro'),
      secondLoginFound: foundEmails.has('pranjalgoswamighy86@gmail.com'),
    }
    return {
      mode: 'READ_ONLY_DEPENDENCY_INVENTORY',
      target: 'isolated-restored-copy',
      databaseHost: expectedHost,
      mutationPerformed: false,
      canonicalTenantId: CANONICAL_ID,
      duplicateTenantId: DUPLICATE_ID,
      identityChecks,
      tenants, users, memberships,
      directTenantIdCounts: directCounts,
      foreignKeyDependencyGraph: graph,
      tenantAttributedDescendantCounts,
      fkPathCoverage: { totalPaths, truncatedTables },
      walletLedgerInventory,
      possibleFileAndObjectStorageColumns: storageColumns,
      limitations: [
        'Indirect descendant rows are attributed through discovered FK paths; UNION removes duplicate hits across alternate paths.',
        'If fkPathCoverage.truncatedTables is non-empty, those tables have incomplete path coverage and must not be considered cleared.',
        'Tables without declared primary keys are counted by ctid within the read-only transaction.',
        'Object-storage columns are candidates only; verify bucket/object ownership and external references.',
        'Inspect unmodeled references in JSON/text fields, logs, payment provider records, and external services.',
        'This inventory does not authorize reassignment, soft-delete, hard-delete, or tenant cleanup.',
      ],
      safeToProceed: false,
    }
  }, { timeout: 120000 })
  console.log(JSON.stringify(report, null, 2))
}

main()
  .catch(error => {
    console.error('[TAHIGO-DEPENDENCY-AUDIT] Refused or failed; no data was modified.', error.message)
    process.exitCode = 1
  })
  .finally(async () => prisma.$disconnect())
