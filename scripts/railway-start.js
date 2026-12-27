/**
 * Railway Startup Script — v4.56 (PostgreSQL + PM2 Cluster)
 * =========================================================
 * v4.56: Complete rewrite for PostgreSQL + PM2 cluster mode
 *   - Removed: SQLite volume mount, symlink, periodic persist
 *   - Removed: file: URL resolution, DB file copy
 *   - Added: PM2 cluster mode startup (2 instances for 512MB RAM)
 *   - Kept: Prisma generate, db push, admin seed, tenant protection
 *
 * DATABASE_URL is now a PostgreSQL connection string set by Railway.
 * No volume mount needed — PostgreSQL manages its own persistence.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto'); // v6.30.3: for random SESSION_SECRET generation

// Keep the startup banner version-neutral; the UI and support prompt read APP_VERSION from src/lib/version.ts.
console.log('=== BizBook Pro Startup (PostgreSQL + Direct Server + Rate-Limited) ===');

// CRITICAL: Delete HOSTNAME so Next.js binds to 0.0.0.0 (fixes Railway 502)
delete process.env.HOSTNAME;

// Set env var defaults
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
// v6.30.3: SECURITY FIX — was a HARDCODED fallback secret
// 'bizbook-pro-stable-dev-secret-9f3a2c7b8d1e' checked into the public repo.
// Anyone reading the repo could forge session tokens for any deployment
// that didn't set SESSION_SECRET explicitly. Now generates a random
// per-boot secret as a last resort (sessions won't survive restarts, but
// at least they're not forgeable). Set SESSION_SECRET in Railway for
// stable sessions across restarts.
//
// v6.30.6: MALFORMED-SECRET GUARD — found in production (screenshot IMG_6903):
// an operator pasted the LITERAL COMMAND 'openssl rand -hex 48' into the
// Railway SESSION_SECRET variable instead of running that command and
// pasting its OUTPUT (a 96-char hex string). The result was a 20-char
// predictable secret — anyone who has seen the README or this comment
// could forge session tokens. The v6.30.3 `if (!SESSION_SECRET)` check
// did NOT catch this, because the variable WAS set (to the wrong value).
// Now we also reject secrets that look like a command/placeholder or are
// shorter than the minimum entropy threshold, and regenerate a strong
// random one as a last resort (with a loud warning).
const _SESSION_SECRET_MIN_LEN = 32; // chars; ~160 bits of entropy for hex
const _secretLooksMalformed = (s) => {
  if (!s || typeof s !== 'string') return true;
  if (s.length < _SESSION_SECRET_MIN_LEN) return true;
  // Reject command strings and obvious placeholders (the operator mis-paste class)
  const lower = s.toLowerCase();
  if (lower.includes('openssl') || lower.includes('rand -') || lower.includes('your-secret') ||
      lower.includes('replace-this') || lower.includes('changeme') || lower.includes('xxx') ||
      s.trim() === '') return true;
  return false;
};
if (_secretLooksMalformed(process.env.SESSION_SECRET)) {
  const wasSet = !!process.env.SESSION_SECRET;
  const shown = wasSet ? `"${String(process.env.SESSION_SECRET).slice(0, 40)}"` : '(unset)';
  console.warn('⚠️  v6.30.6 WARNING: SESSION_SECRET is ' + (wasSet ? 'MALFORMED' : 'not set') + '.');
  console.warn('   Current value (truncated): ' + shown);
  if (wasSet) {
    console.warn('   This usually means the command "openssl rand -hex 48" was pasted as the');
    console.warn('   value instead of its OUTPUT. A short/predictable secret lets attackers');
    console.warn('   forge session tokens. Regenerating a strong random secret for this boot.');
    console.warn('   FIX: run `openssl rand -hex 48` in a terminal and paste the OUTPUT (96 hex');
    console.warn('   chars) as the Railway SESSION_SECRET variable.');
  } else {
    console.warn('   Generating a random per-boot secret. Sessions will NOT survive restarts.');
    console.warn('   Set SESSION_SECRET in Railway for stability.');
  }
  process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
}
process.env.NEXT_TELEMETRY_DISABLED = '1';
process.env.PRISMA_HIDE_UPDATE_MESSAGE = '1';

// v4.56: Verify DATABASE_URL is set (PostgreSQL connection string)
if (!process.env.DATABASE_URL) {
  console.error('========================================');
  console.error('FATAL: DATABASE_URL is not set!');
  console.error('========================================');
  console.error('v4.56 requires PostgreSQL. Set DATABASE_URL to a PostgreSQL connection string:');
  console.error('  postgresql://user:password@host:port/dbname');
  console.error('');
  console.error('On Railway:');
  console.error('  1. Add a PostgreSQL database: + New → Database → PostgreSQL');
  console.error('  2. Link it to your web service');
  console.error('  3. Railway will auto-set DATABASE_URL');
  console.error('========================================');
  process.exit(1);
}

console.log('CWD:', process.cwd());
console.log('PORT:', process.env.PORT || '8080');
// v6.20.0: Removed DATABASE_URL echo — was leaking password's first 8 chars to Railway logs
// Audit finding P0-4: even truncated, a truncated connection string reveals the
// DB username (postgres — the default superuser, itself a bad practice) and the first
// 8 characters of the password. Engineers who need to verify the DB connection should
// check the Railway dashboard Variables tab, NOT the deploy log.
// To verify DB connectivity at startup, the Prisma client init log line below already
// confirms whether the connection succeeded.

// Step 1: Regenerate Prisma client
console.log('→ Regenerating Prisma client...');
try {
  execSync('npx prisma generate', { stdio: 'inherit', env: process.env, cwd: '/app' });
  console.log('✓ Prisma client regenerated');
} catch (e) {
  console.error('[FATAL] Prisma client generation failed; refusing to start with a stale generated client:', e.message);
  process.exit(1);
}

// Step 2: Normalize identities, migrate the super-admin account, and remove the
// explicitly identified test tenant before unique indexes are created.
// Hotfix 2026-12-27: a data review requirement (duplicate identities, an
// FK-locked test tenant, etc.) must not block an unattended deploy — wiring
// this gate as fatal left the HTTP server unbound and Railway served edge
// 502s on every route after PR #379. Run it as an advisory step: on failure,
// log the records needing review and continue; the unique contact indexes are
// then deferred (see step 3) and the migration retries on every restart.
console.log('→ Migrating tenant identities...');
let identityMigrationOk = true;
try {
  execSync('node scripts/migrate-tenant-identities.js', {
    stdio: 'inherit',
    env: process.env,
    cwd: '/app',
  });
  console.log('✓ Tenant identity migration complete');
} catch (e) {
  identityMigrationOk = false;
  console.error('[WARN] Tenant identity migration did not complete; startup continues:', e.message);
  console.error('[WARN] Unique contact indexes (Tenant.phone/email, User.phone) are deferred until the records above are reviewed and this migration succeeds on a later restart.');
}

// Step 3: Push Prisma schema to PostgreSQL (creates tables if missing)
// Never auto-accept destructive schema changes during an application restart.
// If Prisma detects a destructive diff, it must be reviewed and migrated separately.
// Hotfix 2026-12-27: when the identity migration above did not complete, unique
// index creation can legitimately fail (rows still awaiting review). In that
// case retry once with a runtime-relaxed schema that defers ONLY the optional
// contact uniques added by the identity work (Tenant.phone/email, User.phone)
// — never the pre-existing required User.email unique, and never any column,
// table or row. The on-disk schema file is always restored afterwards, so the
// full path (migration + unique indexes) converges on a later boot once the
// identity review completes.
console.log('→ Syncing database schema to PostgreSQL (safe mode)...');
try {
  execSync('npx prisma db push --skip-generate', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL }
  });
  console.log('✓ Database schema synced');
} catch (e) {
  if (!identityMigrationOk) {
    console.error('[WARN] Safe schema sync failed while identity migration is pending (unique index creation blocked by rows under review). Retrying with unique contact indexes deferred:', e.message);
    const schemaPath = path.join(process.cwd(), 'prisma', 'schema.prisma');
    const originalSchema = fs.readFileSync(schemaPath, 'utf8');
    const relaxedSchema = originalSchema
      .split('\n')
      .map((line) => (/@unique/.test(line) && /phone|email/i.test(line) && /String\?/.test(line) ? line.replace('@unique', '').trimEnd() : line))
      .join('\n');
    try {
      fs.writeFileSync(schemaPath, relaxedSchema);
      execSync('npx prisma db push --skip-generate', {
        stdio: 'inherit',
        env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL }
      });
      console.log('✓ Database schema synced (unique contact indexes deferred until identity review completes)');
    } catch (retryError) {
      console.error('[FATAL] Safe Prisma schema sync failed even with unique contact indexes deferred; refusing to start against a potentially incompatible database:', retryError.message);
      process.exit(1);
    } finally {
      fs.writeFileSync(schemaPath, originalSchema);
    }
  } else {
    console.error('[FATAL] Safe Prisma schema sync failed; refusing to start against a potentially incompatible database:', e.message);
    process.exit(1);
  }
}

// Step 4: Seed admin user (idempotent — only creates if empty)
console.log('→ Checking for admin user...');
try {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });

  prisma.user.count().then(async (count) => {
    if (count === 0) {
      console.warn('[SECURITY] Database is empty; no default administrator or password is created. Register an account using a verified email configured as ADMIN_EMAIL or INFRA_OWNER_EMAIL, then sign in.');
    } else {
      console.log('✓ Database has', count, 'users — skipping seed (data preserved)');
    }
    await prisma.$disconnect();
    runTenantProtectionCheck();
    runAutoRepairIfEnabled();
    runStartupBackup();
    cleanupLoginAttempts(); // v6.21.0: Clean old login attempts for rate limiting
    runSubscriptionDedupIfEnabled();
    startServer();
  }).catch((err) => {
    console.log('⚠️ Seed check failed:', err.message);
    runTenantProtectionCheck();
    runAutoRepairIfEnabled();
    runStartupBackup();
    cleanupLoginAttempts();
    runSubscriptionDedupIfEnabled();
    startServer();
  });
} catch (e) {
  console.log('⚠️ Prisma error:', e.message);
  runTenantProtectionCheck();
  runAutoRepairIfEnabled();
  runStartupBackup();
  cleanupLoginAttempts();
  runSubscriptionDedupIfEnabled();
  startServer();
}

// Destructive subscription/role repairs are opt-in, never implicit at deploy time.
// Enable only for a reviewed maintenance window with a verified backup.
function runAutoRepairIfEnabled() {
  if (process.env.ENABLE_STARTUP_DATA_REPAIR !== 'true') {
    console.log('[AUTO-REPAIR] Skipped: ENABLE_STARTUP_DATA_REPAIR is not explicitly true.');
    return;
  }
  runAutoRepair();
}

function runSubscriptionDedupIfEnabled() {
  if (process.env.ENABLE_STARTUP_SUBSCRIPTION_DEDUP !== 'true') {
    console.log('[DEDUP] Skipped: ENABLE_STARTUP_SUBSCRIPTION_DEDUP is not explicitly true.');
    return;
  }
  runSubscriptionDedup();
}

// === v6.12: Auto-Repair Corrupted Data ===
// Runs on every startup. Fixes:
// 1. Owners (isOwner=true) with role != MAIN_ADMIN → restore to MAIN_ADMIN
// 2. Multiple subscription records for the same owner → consolidate into ONE wallet
// 3. Owner's User.role set to VIEW_ONLY when hours remain → restore to MAIN_ADMIN
function runAutoRepair() {
  console.log('[AUTO-REPAIR] Starting automatic data repair...');
  try {
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });

    prisma.userTenant.findMany({
      where: { isOwner: true, role: { not: 'MAIN_ADMIN' } },
      include: { user: true, tenant: true },
    }).then(async (corruptedOwners) => {
      let fixedCount = 0;

      // 1. Fix corrupted owner roles
      for (const ut of corruptedOwners) {
        await prisma.userTenant.update({
          where: { id: ut.id },
          data: { role: 'MAIN_ADMIN' },
        });

        // Fix User.role too (if they have hours remaining)
        const sub = await prisma.subscription.findFirst({
          where: { tenantId: ut.tenantId },
        }).catch(() => null);
        const hasHours = sub && sub.remainingSeconds > 0;
        if (hasHours) {
          await prisma.user.update({
            where: { id: ut.userId },
            data: { role: 'MAIN_ADMIN' },
          });
        }
        console.log(`[AUTO-REPAIR] Fixed owner ${ut.user.email} in ${ut.tenant.name}: ${ut.role} → MAIN_ADMIN`);
        fixedCount++;
      }

      // 2. Consolidate wallets: for each owner with multiple subscriptions,
      // sum all hours into the FIRST subscription and zero out the rest
      const allOwners = await prisma.userTenant.findMany({
        where: { isOwner: true, role: 'MAIN_ADMIN' },
        select: { userId: true, tenantId: true },
      });

      // Group by userId
      const ownerMap = {};
      for (const o of allOwners) {
        if (!ownerMap[o.userId]) ownerMap[o.userId] = [];
        ownerMap[o.userId].push(o.tenantId);
      }

      let walletsConsolidated = 0;
      for (const [userId, tenantIds] of Object.entries(ownerMap)) {
        if (tenantIds.length < 2) continue; // Only one company, no consolidation needed

        // v6.29.4: CRITICAL FIX — exclude CONVERTED_TO_VIEW_ONLY subs from the
        // re-sum. Previously this query fetched ALL subs (including ones that
        // had already been zeroed on a prior deploy), so every restart re-summed
        // 'wallet.remainingSeconds + 0 + 0 + ...' and wrote the SAME total back.
        // That was harmless IF the user hadn't spent AI time between deploys —
        // but if they had, the consumed minutes got silently re-credited to the
        // wallet. Excluding CONVERTED_TO_VIEW_ONLY here makes the consolidation
        // idempotent across deploys: a sub that's already been zeroed stays zeroed,
        // and only ACTIVE subs contribute to the wallet total.
        const subs = await prisma.subscription.findMany({
          where: {
            tenantId: { in: tenantIds },
            status: { not: 'CONVERTED_TO_VIEW_ONLY' },
          },
          orderBy: { createdAt: 'asc' },
        });

        if (subs.length < 2) continue;

        const totalRemaining = subs.reduce((sum, s) => sum + s.remainingSeconds, 0);
        const totalSeconds = subs.reduce((sum, s) => sum + s.totalSeconds, 0);

        // Give ALL hours to the FIRST subscription (the wallet)
        await prisma.subscription.update({
          where: { id: subs[0].id },
          data: {
            remainingSeconds: totalRemaining,
            totalSeconds: totalSeconds,
            status: totalRemaining > 0 ? 'ACTIVE' : 'CONVERTED_TO_VIEW_ONLY',
          },
        });

        // Zero out the rest
        for (let i = 1; i < subs.length; i++) {
          await prisma.subscription.update({
            where: { id: subs[i].id },
            data: {
              remainingSeconds: 0,
              status: 'CONVERTED_TO_VIEW_ONLY',
            },
          });
        }

        console.log(`[AUTO-REPAIR] Consolidated ${subs.length} subscriptions for user ${userId}: ${totalRemaining}s → wallet (first sub)`);
        walletsConsolidated++;
      }

      // 3. Fix owners whose User.role is VIEW_ONLY but should be MAIN_ADMIN
      // (only if wallet has hours)
      for (const [userId, tenantIds] of Object.entries(ownerMap)) {
        const walletSub = await prisma.subscription.findFirst({
          where: { tenantId: { in: tenantIds } },
          orderBy: { createdAt: 'asc' },
        }).catch(() => null);

        if (walletSub && walletSub.remainingSeconds > 0) {
          const userRecord = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
          if (userRecord && userRecord.role === 'VIEW_ONLY') {
            await prisma.user.update({
              where: { id: userId },
              data: { role: 'MAIN_ADMIN' },
            });
            console.log(`[AUTO-REPAIR] Restored owner ${userRecord.email}: User.role VIEW_ONLY → MAIN_ADMIN (hours available)`);
            fixedCount++;
          }
        }
      }

      console.log(`[AUTO-REPAIR] ✅ Complete. Fixed ${fixedCount} owner role(s), consolidated ${walletsConsolidated} wallet(s).`);
      await prisma.$disconnect();
    }).catch((err) => {
      console.log('[AUTO-REPAIR] ⚠️ Error:', err.message);
    });
  } catch (e) {
    console.log('[AUTO-REPAIR] ⚠️ Failed:', e.message);
  }
}

// === Tenant Protection Check ===
function runTenantProtectionCheck() {
  if (process.env.SKIP_TENANT_PROTECTION === 'true') {
    console.log('[TENANT-PROTECT] [WARN] SKIP_TENANT_PROTECTION=true — skipping check');
    return;
  }
  try {
    const protectScript = path.join(__dirname, 'protect-tenants.js');
    if (fs.existsSync(protectScript)) {
      console.log('→ Running tenant protection check...');
      execSync(`node "${protectScript}"`, {
        stdio: 'inherit',
        env: process.env,
      });
    } else {
      console.log('[TENANT-PROTECT] protect-tenants.js not found — skipping check');
    }
  } catch (e) {
    console.error('[TENANT-PROTECT] Error:', e.message);
    console.error('[TENANT-PROTECT] Set SKIP_TENANT_PROTECTION=true to bypass on first deploy');
  }
}

// === v6.21.0: LoginAttempt Cleanup ===
// Delete login attempts older than 24 hours to keep the table small.
// At ~100 attempts/day at current traffic, the table stays under 1000 rows.
// This runs on every container startup (before Next.js starts).
async function cleanupLoginAttempts() {
  try {
    console.log('→ Cleaning up old login attempts...');
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago
    const result = await prisma.loginAttempt.deleteMany({
      where: { attemptedAt: { lt: cutoff } },
    });

    console.log(`[CLEANUP] ✓ Deleted ${result.count} old login attempt(s) older than 24h`);
    await prisma.$disconnect();
  } catch (err) {
    // Non-blocking: if cleanup fails, old attempts will eventually age out
    // via the 15-minute window check in the rate limiter itself.
    console.warn('[CLEANUP] ⚠️ LoginAttempt cleanup failed (non-blocking):', err.message);
  }
}

// === v6.24.0: One-Time Subscription Dedup ===
// Runs the dedupe-subscriptions.js script to permanently remove duplicate
// subscription rows. After this runs once, the auto-repair should find
// 0 duplicates on all future startups.
function runSubscriptionDedup() {
  try {
    console.log('→ Running subscription dedup (one-time fix)...');
    execSync('node scripts/dedupe-subscriptions.js', {
      stdio: 'inherit',
      env: process.env,
      cwd: '/app',
    });
  } catch (err) {
    // Non-blocking: if dedup fails, the auto-repair will continue to handle it
    console.warn('[DEDUP] ⚠️ Subscription dedup failed (non-blocking):', err.message);
  }
}

// === v4.115: Automatic Startup Backup ===
// On every successful startup, export all tenant data to a JSON file.
// This protects against database resets — if Railway loses the DB volume,
// the backup file is still on the container's /tmp filesystem (persists
// across restarts within the same deployment, but NOT across new deploys).
// For true cross-deploy protection, users should use the Emergency Backup
// page (/emergency-backup.html) to download a copy to their own computer.
function runStartupBackup() {
  try {
    const backupScript = path.join(__dirname, 'startup-backup.js');
    if (fs.existsSync(backupScript)) {
      console.log('→ Creating automatic startup backup...');
      execSync(`node "${backupScript}"`, {
        stdio: 'inherit',
        env: process.env,
      });
    }
  } catch (e) {
    console.error('[STARTUP-BACKUP] Error:', e.message);
    // Non-blocking — don't fail startup if backup fails
  }
}

// === Start Server (v4.56: PM2 Cluster Mode) ===
function startServer() {
  console.log('→ Starting Next.js server (direct mode, no PM2)...');

  const standaloneDir = path.join(process.cwd(), '.next', 'standalone');

  if (!fs.existsSync(path.join(standaloneDir, 'server.js'))) {
    console.log('⚠️ Standalone server.js not found at', path.join(standaloneDir, 'server.js'));
    console.log('→ Trying non-standalone Next.js start...');
    try {
      execSync('npx next start -p ' + (process.env.PORT || '8080') + ' -H 0.0.0.0', {
        stdio: 'inherit',
        env: process.env,
      });
    } catch (e) {
      console.error('Failed to start server:', e.message);
      process.exit(1);
    }
    return;
  }

  // Create Prisma symlinks for standalone (same as before)
  const prismaDir = path.join(standaloneDir, 'node_modules', '@prisma');
  if (fs.existsSync(prismaDir)) {
    const clientDir = path.join(prismaDir, 'client');
    if (fs.existsSync(clientDir)) {
      const chunksDir = path.join(standaloneDir, '.next', 'server', 'chunks');
      if (fs.existsSync(chunksDir)) {
        const files = fs.readdirSync(chunksDir);
        const hashPattern = /@prisma\/client-([a-f0-9]+)/g;
        const hashes = new Set();
        for (const f of files) {
          try {
            const content = fs.readFileSync(path.join(chunksDir, f), 'utf-8');
            let match;
            while ((match = hashPattern.exec(content)) !== null) hashes.add(match[1]);
          } catch {}
        }
        for (const hash of hashes) {
          const linkPath = path.join(prismaDir, 'client-' + hash);
          if (!fs.existsSync(linkPath)) {
            try { fs.symlinkSync('client', linkPath, 'dir'); } catch {}
          }
        }
        const knownHash = '2c3a283f134fdcb6';
        const knownLink = path.join(prismaDir, 'client-' + knownHash);
        if (!fs.existsSync(knownLink) && fs.existsSync(clientDir)) {
          try { fs.symlinkSync('client', knownLink, 'dir'); } catch {}
        }
      }
    }
  }

  // Copy static files if missing
  const staticSrc = path.join(process.cwd(), '.next', 'static');
  const staticDst = path.join(standaloneDir, '.next', 'static');
  if (fs.existsSync(staticSrc) && !fs.existsSync(staticDst)) {
    fs.mkdirSync(path.dirname(staticDst), { recursive: true });
    try { execSync('cp -r ' + staticSrc + ' ' + staticDst); } catch {}
  }

  // Copy public files
  const publicSrc = path.join(process.cwd(), 'public');
  const publicDst = path.join(standaloneDir, 'public');
  if (fs.existsSync(publicSrc) && !fs.existsSync(publicDst)) {
    try { execSync('cp -r ' + publicSrc + ' ' + publicDst); } catch {}
  }

  // Copy prisma directory (for schema)
  const prismaSrc = path.join(process.cwd(), 'prisma');
  const prismaDst = path.join(standaloneDir, 'prisma');
  if (fs.existsSync(prismaSrc) && !fs.existsSync(prismaDst)) {
    try { execSync('cp -r ' + prismaSrc + ' ' + prismaDst); } catch {}
  }

  // v4.56: NO MORE DB FILE COPY — PostgreSQL is network-based, no files to copy

  // v4.121: Copy ecosystem.config.js BEFORE chdir (fixes PM2 not starting)
  const originalDir = process.cwd();
  const pm2ConfigSrc = path.join(originalDir, 'ecosystem.config.js');
  const pm2ConfigDst = path.join(standaloneDir, 'ecosystem.config.js');
  if (fs.existsSync(pm2ConfigSrc) && !fs.existsSync(pm2ConfigDst)) {
    try { fs.copyFileSync(pm2ConfigSrc, pm2ConfigDst); } catch {}
  }

  // Change to standalone dir
  process.chdir(standaloneDir);
  console.log('→ Working directory:', process.cwd());

  // v6.24.0: Removed PM2 entirely — it failed on every startup since v4.56.
  // PM2's daemon IPC mechanism doesn't work in Railway's container environment.
  // The fallback to direct server.js was always used anyway, so PM2 was just
  // adding ~200ms of startup overhead + error log noise on every restart.
  //
  // Railway provides container-level process management (auto-restart on crash,
  // health checks, multi-replica scaling), so PM2 is redundant.
  //
  // If you need more throughput: upgrade the Railway plan or add replicas
  // via Railway's service settings (not PM2 cluster mode).

  // Start Next.js standalone server directly
  console.log('→ Starting Next.js standalone server (direct mode, no PM2)...');
  require(path.join(standaloneDir, 'server.js'));
}
