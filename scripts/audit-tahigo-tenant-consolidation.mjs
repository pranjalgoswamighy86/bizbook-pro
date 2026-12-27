/**
 * Read-only preflight for the approved Tahigo International tenant consolidation.
 *
 * This script deliberately has NO mutation path. It verifies the two expected
 * tenants and login identities, then counts direct tenantId and FK references.
 * It must run against a restored backup or other isolated database first.
 *
 * Usage: node scripts/audit-tahigo-tenant-consolidation.mjs
 */
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()
const CANONICAL = {
  tenantId: 'cmqo61ixf0000pl01qjwq7tz8',
  email: 'pranjalgoswamighy86@gmail.com',
}
const DUPLICATE = {
  tenantId: 'cmqo65a7w0008pl01awxi050c',
  email: 'pranjalgoswamighy86@gmail.com',
}

function quoteIdentifier(value) {
  return '"' + String(value).replaceAll('"', '""') + '"'
}

async function countReferences(schema, table, column, tenantId) {
  const qualified = schema + '.' + table
  const sql = `SELECT COUNT(*)::bigint AS count FROM ${quoteIdentifier(schema)}.${quoteIdentifier(table)} WHERE ${quoteIdentifier(column)} = $1`
  const rows = await prisma.$queryRawUnsafe(sql, tenantId)
  return { table: qualified, column, count: Number(rows[0]?.count ?? 0) }
}

async function main() {
  const tenants = await prisma.tenant.findMany({
    where: { id: { in: [CANONICAL.tenantId, DUPLICATE.tenantId] } },
    select: { id: true, name: true, email: true, isDeleted: true, createdAt: true },
  })
  const users = await prisma.user.findMany({
    where: { email: { in: [CANONICAL.email, DUPLICATE.email] } },
    select: { id: true, email: true, tenantId: true, role: true, isActive: true, isDeleted: true, sessionVersion: true },
  })
  const memberships = await prisma.userTenant.findMany({
    where: {
      OR: [
        { tenantId: CANONICAL.tenantId },
        { tenantId: DUPLICATE.tenantId },
        { user: { email: { in: [CANONICAL.email, DUPLICATE.email] } } },
      ],
    },
    select: { id: true, userId: true, tenantId: true, role: true, isOwner: true, user: { select: { email: true } } },
  })

  const tenantIdColumns = await prisma.$queryRawUnsafe(`
    SELECT table_schema AS schema, table_name AS table, column_name AS column
    FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenantId'
    ORDER BY table_name
  `)

  const references = []
  for (const item of tenantIdColumns) {
    const canonical = await countReferences(item.schema, item.table, item.column, CANONICAL.tenantId)
    const duplicate = await countReferences(item.schema, item.table, item.column, DUPLICATE.tenantId)
    references.push({ ...item, canonicalCount: canonical.count, duplicateCount: duplicate.count })
  }

  const foreignKeys = await prisma.$queryRawUnsafe(`
    SELECT tc.table_schema AS schema, tc.table_name AS table,
           kcu.column_name AS column, ccu.table_name AS referenced_table,
           ccu.column_name AS referenced_column, rc.delete_rule AS delete_rule
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
    JOIN information_schema.referential_constraints rc
      ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_schema = 'public'
      AND ccu.table_name = 'Tenant'
    ORDER BY tc.table_name, kcu.column_name
  `)

  const expectedTenantIds = new Set([CANONICAL.tenantId, DUPLICATE.tenantId])
  const foundTenantIds = new Set(tenants.map((tenant) => tenant.id))
  const expectedEmails = new Set([CANONICAL.email, DUPLICATE.email])
  const foundEmails = new Set(users.map((user) => user.email.toLowerCase()))
  const identityChecks = {
    bothExpectedTenantsFound: [...expectedTenantIds].every((id) => foundTenantIds.has(id)),
    bothExpectedUsersFound: [...expectedEmails].every((email) => foundEmails.has(email)),
    canonicalTenantMatchesExpectedEmail: tenants.some((t) => t.id === CANONICAL.tenantId && t.email?.toLowerCase() === CANONICAL.email),
    duplicateTenantMatchesExpectedEmail: tenants.some((t) => t.id === DUPLICATE.tenantId && t.email?.toLowerCase() === DUPLICATE.email),
  }

  console.log(JSON.stringify({
    mode: 'READ_ONLY_DRY_RUN',
    mutationPerformed: false,
    canonical: CANONICAL,
    duplicate: DUPLICATE,
    identityChecks,
    tenants,
    users,
    memberships,
    tenantIdReferences: references,
    tenantForeignKeys: foreignKeys,
    safeToProceed: Object.values(identityChecks).every(Boolean),
    warning: 'Counts are an inventory only. Review every dependency, subscription/recharge/usage record, cross-tenant reference, and file/object-storage reference before authorizing any deletion.',
  }, null, 2))
}

main()
  .catch((error) => {
    console.error('[TENANT-AUDIT] Failed; no data was modified.', error)
    process.exitCode = 1
  })
  .finally(async () => prisma.$disconnect())
