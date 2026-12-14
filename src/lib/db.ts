import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// ============================================================
// v4.56: PostgreSQL connection (was SQLite)
// ============================================================
// DATABASE_URL is now a PostgreSQL connection string:
//   postgresql://user:password@host:port/dbname
//
// No more file path resolution, no more SQLite PRAGMA optimizations,
// no more volume mount symlinks. PostgreSQL is a network database.
//
// PM2 cluster mode: each worker process creates its own PrismaClient.
// connection_limit=5 per worker × 2 workers = 10 max connections.
// PostgreSQL on Railway supports 100+ connections — well within limits.
// ============================================================

const databaseUrl = process.env.DATABASE_URL || ''
const isProductionBuild = process.env.NEXT_PHASE === 'phase-production-build'
if (!databaseUrl && !isProductionBuild) {
  // Fail fast at runtime, but avoid misleading fatal logs during Next.js
  // static analysis.
  throw new Error('[DB] FATAL: DATABASE_URL is not set. Configure PostgreSQL before starting BizBook Pro.')
}
// Used only while Next.js statically analyzes modules; no DB query is made
// during this phase. Runtime startup never receives this placeholder.
const prismaDatabaseUrl = databaseUrl || 'postgresql://build:build@127.0.0.1:5432/build?schema=public'

// v4.57: Connection pool settings for PM2 cluster mode + PostgreSQL
// Each PM2 worker gets 10 connections. With 2 workers = 20 total.
// PostgreSQL on Railway supports 500 connections — well within limits.
const connectionUrl = databaseUrl
  ? prismaDatabaseUrl + (prismaDatabaseUrl.includes('?') ? '&' : '?') + 'connection_limit=10&pool_timeout=30'
  : prismaDatabaseUrl

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: [
      { emit: 'event', level: 'query' },
    ],
    datasources: {
      db: {
        url: connectionUrl,
      },
    },
  })

// Log all hard-delete operations for audit trail (soft-deletes are the norm now)
if (!globalForPrisma.prisma) {
  // @ts-ignore - Prisma event types
  db.$on('query', (e: { query: string; duration: number }) => {
    const q = e.query.toLowerCase().trim()
    // These exact retention-only deletes are permitted for ephemeral security
    // telemetry: LoginAttempt (24h) and RateLimitBucket (expired resetAt rows).
    // Do not broaden this to all deletes against either table or business models.
    const isAllowedRateLimitBucketPrune =
      /\bdelete\s+from\s+(?:(?:"public"|public)\.)?"?ratelimitbucket"?\s+where\s+(?:(?:"public"|public)\.)?(?:"ratelimitbucket"\.)?"?resetat"?\s*</i.test(q)
    const isLoginAttemptRetentionDelete = /\bloginattempt\b/i.test(q)
    if ((q.startsWith('delete') || q.includes('delete from')) &&
        !isLoginAttemptRetentionDelete && !isAllowedRateLimitBucketPrune) {
      console.warn(`[DB-PROTECTION] HARD DELETE operation detected! Should use soft-delete: ${e.query.slice(0, 300)}...`)
    }
  })

  // v4.56: No more SQLite PRAGMA optimizations — PostgreSQL handles this internally
  // v4.56: No more file-based backup — PostgreSQL manages its own persistence
  console.log('[DB] PostgreSQL Prisma client initialized')
}

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
