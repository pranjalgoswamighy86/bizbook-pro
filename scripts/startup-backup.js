/**
 * PostgreSQL startup snapshot for BizBook Pro.
 *
 * This is a local-volume recovery snapshot, not an off-site backup. It exports
 * every base table in PostgreSQL's public schema from one repeatable-read
 * transaction. A failed table read aborts the snapshot; partial files are never
 * presented as successful backups.
 */

const fs = require('fs');
const path = require('path');

const configuredMount = process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim();
const mountedDataDir = configuredMount || (fs.existsSync('/app/data') ? '/app/data' : null);
const dataRoot = mountedDataDir || path.join(process.cwd(), 'db');
const BACKUP_DIR = path.resolve(
  process.env.BIZBOOK_STARTUP_BACKUP_DIR?.trim() ||
  path.join(dataRoot, 'bizbook-backups', 'startup')
);
const MAX_BACKUPS = 10;

function log(level, msg) {
  const colors = { ERROR: '\x1b[31m', WARN: '\x1b[33m', INFO: '\x1b[36m', OK: '\x1b[32m', reset: '\x1b[0m' };
  console.log(`${colors[level] || ''}[STARTUP-BACKUP] [${level}]${colors.reset} ${msg}`);
}

function serializeBackupValue(_key, value) {
  // JSON.stringify cannot serialize BigInt values returned by PostgreSQL.
  return typeof value === 'bigint' ? value.toString() : value;
}

async function loadPrisma() {
  try {
    const { PrismaClient } = require('@prisma/client');
    return new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  } catch (err) {
    log('ERROR', `Failed to load Prisma: ${err.message}`);
    return null;
  }
}

async function exportDatabase(prisma) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRawUnsafe(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
    );
    const tables = rows.map((row) => row.table_name);

    if (tables.length === 0) {
      throw new Error('No PostgreSQL base tables were discovered; refusing to create an empty backup.');
    }

    const data = {};
    let totalRecords = 0;

    for (const table of tables) {
      // Identifiers cannot be parameterized. Escape embedded quotes before
      // placing the catalog-provided table name in the SQL identifier.
      const quotedTable = `"${String(table).replace(/"/g, '""')}"`;
      const records = await tx.$queryRawUnsafe(`SELECT * FROM ${quotedTable}`);
      if (!Array.isArray(records)) {
        throw new Error(`Unexpected query result while backing up table ${table}.`);
      }
      data[table] = records;
      totalRecords += records.length;
    }

    return {
      _metadata: {
        software: 'BizBook Pro',
        exportDate: new Date().toISOString(),
        exportMethod: 'startup-postgresql-repeatable-read',
        database: 'PostgreSQL',
        schema: 'public',
        tableCount: tables.length,
        totalRecords,
      },
      data,
    };
  }, {
    isolationLevel: 'RepeatableRead',
    maxWait: 10000,
    timeout: 120000,
  });
}

async function main() {
  if (!process.env.DATABASE_URL) {
    log('WARN', 'DATABASE_URL not set — skipping startup backup');
    return;
  }

  const prisma = await loadPrisma();
  if (!prisma) {
    log('ERROR', 'Could not initialize Prisma — startup backup was not created');
    return;
  }

  let tempPath = null;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });

    const backupData = await exportDatabase(prisma);
    const jsonStr = JSON.stringify(backupData, serializeBackupValue, 2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `bizbook_startup_${timestamp}.json`;
    const filepath = path.join(BACKUP_DIR, filename);
    tempPath = `${filepath}.tmp-${process.pid}`;

    // Write to a private temporary file, then atomically publish the snapshot.
    fs.writeFileSync(tempPath, jsonStr, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, filepath);
    tempPath = null;

    const sizeMB = (Buffer.byteLength(jsonStr, 'utf-8') / (1024 * 1024)).toFixed(2);
    log('OK', `Startup backup created: ${filepath} (${sizeMB} MB, ${backupData._metadata.tableCount} tables, ${backupData._metadata.totalRecords} records)`);

    // Retention runs only after a complete backup has been published.
    const files = fs.readdirSync(BACKUP_DIR)
      .filter((file) => /^bizbook_startup_.*\.json$/.test(file))
      .sort()
      .reverse();

    for (const oldFile of files.slice(MAX_BACKUPS)) {
      try {
        fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
      } catch (err) {
        log('WARN', `Could not remove expired backup ${oldFile}: ${err.message}`);
      }
    }
    log('INFO', `Retention complete — keeping up to ${MAX_BACKUPS} snapshots`);
  } catch (err) {
    if (tempPath) {
      try { fs.unlinkSync(tempPath); } catch {}
    }
    log('ERROR', `Startup backup failed; no new snapshot was published: ${err.message}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  log('ERROR', `Fatal startup backup error: ${err.message}`);
});
