#!/usr/bin/env node
// Static inventory of API routes: auth helpers, tenant verification, raw SQL, prisma use.
// Usage: node scripts/audit-api-surface.mjs [--json]
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}
const rel = (p) => path.relative(root, p).split(path.sep).join('/')

const AUTH = ['requireAuthAndTenant', 'requireAuthAndRole', 'requireTenantAccess', 'requireTenantRole', 'requireAuth', 'requireDebugAccess', 'requireCronSecret', 'verifySessionToken', 'getSessionTokenFromRequest']
const TENANT_VERIFY = ['requireAuthAndTenant', 'requireAuthAndRole', 'requireTenantAccess', 'requireTenantRole']

export function auditRoute(file) {
  const src = fs.readFileSync(file, 'utf8')
  const methods = [...src.matchAll(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1])
  const auth = AUTH.filter((a) => new RegExp('\\b' + a + '\\b').test(src))
  const tenantVerified = TENANT_VERIFY.some((a) => new RegExp('\\b' + a + '\\b').test(src))
  const rawSql = [...src.matchAll(/\$(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe)\b/g)].map((m) => m[1])
  const unsafeRaw = rawSql.filter((r) => /Unsafe/.test(r)).length
  const prismaCalls = (src.match(/\b(db|tx|prisma)\.[a-zA-Z]+\.(findMany|findFirst|findUnique|update|updateMany|delete|deleteMany|create|createMany|upsert|count|aggregate|groupBy)\b/g) || []).length
  const usesSessionTenantFromUserRow = /auth\.user\.tenantId|user\.tenantId/.test(src)
  return { file: rel(file), lines: src.split('\n').length, methods, auth, tenantVerified, rawSql, unsafeRaw, prismaCalls, usesSessionTenantFromUserRow }
}

export function runAudit() {
  const routes = walk(path.join(root, 'src/app/api')).filter((f) => /route\.tsx?$/.test(f)).sort()
  const pageRoutes = walk(path.join(root, 'src/app')).filter((f) => /route\.tsx?$/.test(f) && !f.includes('/api/')).sort()
  const appFiles = walk(path.join(root, 'src/app')).filter((f) => !f.includes('/api/')).sort()
  const libFiles = walk(path.join(root, 'src/lib')).sort()
  return {
    routes: [...routes, ...pageRoutes].map(auditRoute),
    appFiles: appFiles.map(rel),
    libFiles: libFiles.map(rel),
    schema: { file: 'prisma/schema.prisma', models: (fs.readFileSync('prisma/schema.prisma', 'utf8').match(/^model\s/gm) || []).length },
  }
}

if (process.argv[1] && process.argv[1].endsWith('audit-api-surface.mjs')) {
  const r = runAudit()
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2))
  else for (const x of r.routes) console.log([x.file, x.methods.join(','), x.auth.join('+') || 'NONE', x.tenantVerified ? 'tenant-verified' : 'no-tenant-check', 'raw=' + x.rawSql.length, 'prisma=' + x.prismaCalls].join(' | '))
}
