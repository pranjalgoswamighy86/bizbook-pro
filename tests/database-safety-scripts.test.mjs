import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const backup = readFileSync('scripts/db-backup.sh', 'utf8')
const safePush = readFileSync('scripts/db-safe-push.sh', 'utf8')

test('database backup detects PostgreSQL and creates verifiable custom-format dumps', () => {
  assert.ok(backup.includes('postgresql://*'))
  assert.ok(backup.includes('pg_dump --format=custom'))
  assert.ok(backup.includes('pg_restore --list'))
  assert.ok(backup.includes('mv "$temp" "$target"'))
})

test('database backup retains SQLite support with integrity validation', () => {
  assert.ok(backup.includes('sqlite3 "$DB_PATH" ".backup'))
  assert.ok(backup.includes('PRAGMA quick_check'))
})

test('database restore requires an explicit source file and confirmation', () => {
  assert.ok(backup.includes('BIZBOOK_CONFIRM_DATABASE_RESTORE'))
  assert.ok(backup.includes('Specify an existing backup file'))
  assert.ok(backup.includes('Creating a fresh pre-restore PostgreSQL backup'))
})

test('schema sync backs up first and never auto-restores a stale snapshot', () => {
  assert.ok(safePush.indexOf('./scripts/db-backup.sh backup') < safePush.indexOf('npx prisma db push'))
  assert.ok(safePush.includes('No automatic restore was attempted'))
  assert.ok(!safePush.includes('./scripts/db-backup.sh restore'))
})

test('restore keeps its selected source backup out of retention pruning', () => {
  assert.ok(backup.includes('local protected_file="${1:-}"'))
  assert.ok(backup.includes('backup_postgres "$source"'))
  assert.ok(backup.includes('backup_sqlite "$source"'))
  assert.ok(backup.includes('"$old_file" == "$protected_file"'))
})

test('database maintenance shell scripts pass bash syntax validation', () => {
  execFileSync('bash', ['-n', 'scripts/db-backup.sh'])
  execFileSync('bash', ['-n', 'scripts/db-safe-push.sh'])
})

test('both supported Railway build paths include PostgreSQL backup client tools', () => {
  const nixpacks = readFileSync('nixpacks.toml', 'utf8')
  const dockerfile = readFileSync('Dockerfile', 'utf8')
  assert.ok(nixpacks.includes("'postgresql'"))
  assert.ok(dockerfile.includes('postgresql-client'))
})
