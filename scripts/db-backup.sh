#!/usr/bin/env bash
# Provider-aware BizBook Pro database backup utility.
# PostgreSQL is used in production; SQLite remains supported for local installs.
set -Eeuo pipefail
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_PATH="${BIZBOOK_SQLITE_PATH:-${ROOT_DIR}/db/custom.db}"
DATA_ROOT="${RAILWAY_VOLUME_MOUNT_PATH:-}"
if [[ -z "$DATA_ROOT" && -d /app/data ]]; then DATA_ROOT="/app/data"; fi
if [[ -z "$DATA_ROOT" ]]; then DATA_ROOT="${ROOT_DIR}/db"; fi
BACKUP_DIR="${BIZBOOK_BACKUP_DIR:-${DATA_ROOT}/bizbook-backups/manual}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%S)-$$"

is_postgres() {
  [[ "${DATABASE_URL:-}" == postgres://* || "${DATABASE_URL:-}" == postgresql://* ]]
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "ERROR: Required command '$1' is not installed. No database operation was performed." >&2
    exit 1
  }
}

prune_backups() {
  local protected_file="${1:-}"
  local files
  files="$(ls -1t "$BACKUP_DIR"/bizbook_postgres_*.dump "$BACKUP_DIR"/bizbook_sqlite_*.db 2>/dev/null || true)"
  if [[ -n "$files" ]]; then
    printf '%s\n' "$files" | tail -n +21 | while IFS= read -r old_file; do
      [[ -z "$old_file" || "$old_file" == "$protected_file" ]] && continue
      rm -f -- "$old_file"
    done
  fi
}

backup_postgres() {
  local protected_file="${1:-}"
  require_command pg_dump
  require_command pg_restore
  mkdir -p "$BACKUP_DIR"
  local target="${BACKUP_DIR}/bizbook_postgres_${TIMESTAMP}.dump"
  local temp="${target}.tmp"
  pg_dump --format=custom --no-owner --no-acl --file "$temp" "$DATABASE_URL"
  pg_restore --list "$temp" >/dev/null
  chmod 600 "$temp"
  mv "$temp" "$target"
  echo "PostgreSQL backup verified and published: $target"
  prune_backups "$protected_file"
}

backup_sqlite() {
  local protected_file="${1:-}"
  require_command sqlite3
  [[ -f "$DB_PATH" ]] || { echo "ERROR: SQLite database not found: $DB_PATH" >&2; exit 1; }
  mkdir -p "$BACKUP_DIR"
  local target="${BACKUP_DIR}/bizbook_sqlite_${TIMESTAMP}.db"
  local temp="${target}.tmp"
  sqlite3 "$DB_PATH" ".backup '$temp'"
  [[ "$(sqlite3 "$temp" 'PRAGMA quick_check;')" == "ok" ]] || {
    rm -f "$temp"
    echo "ERROR: SQLite backup failed integrity validation." >&2
    exit 1
  }
  chmod 600 "$temp"
  mv "$temp" "$target"
  echo "SQLite backup verified and published: $target"
  prune_backups "$protected_file"
}

list_backups() {
  mkdir -p "$BACKUP_DIR"
  echo "Available backup files in $BACKUP_DIR:"
  ls -lht "$BACKUP_DIR"/bizbook_postgres_*.dump "$BACKUP_DIR"/bizbook_sqlite_*.db 2>/dev/null || echo "No backups found"
}

restore_backup() {
  local source="${2:-}"
  [[ -n "$source" && -f "$source" ]] || {
    echo "ERROR: Specify an existing backup file: $0 restore /path/to/backup" >&2
    exit 1
  }
  [[ "${BIZBOOK_CONFIRM_DATABASE_RESTORE:-}" == "RESTORE" ]] || {
    echo "REFUSED: Restore overwrites the target database. Set BIZBOOK_CONFIRM_DATABASE_RESTORE=RESTORE only after verifying the target and backup." >&2
    exit 1
  }

  if is_postgres; then
    [[ "$source" == *.dump ]] || { echo "ERROR: PostgreSQL restore requires a custom-format .dump backup." >&2; exit 1; }
    require_command pg_dump
    require_command pg_restore
    echo "Creating a fresh pre-restore PostgreSQL backup..."
    backup_postgres "$source"
    pg_restore --list "$source" >/dev/null
    pg_restore --clean --if-exists --single-transaction --exit-on-error --no-owner --no-acl --dbname "$DATABASE_URL" "$source"
    echo "PostgreSQL restore completed from: $source"
  else
    [[ "$source" == *.db ]] || { echo "ERROR: SQLite restore requires a .db backup." >&2; exit 1; }
    require_command sqlite3
    [[ -f "$DB_PATH" ]] || { echo "ERROR: Target SQLite database not found: $DB_PATH" >&2; exit 1; }
    [[ "$(sqlite3 "$source" 'PRAGMA quick_check;')" == "ok" ]] || { echo "ERROR: Source SQLite backup failed integrity validation." >&2; exit 1; }
    backup_sqlite "$source"
    local temp="${DB_PATH}.restore.tmp.$$"
    cp -- "$source" "$temp"
    chmod 600 "$temp"
    mv "$temp" "$DB_PATH"
    echo "SQLite restore completed from: $source"
  fi
}

case "${1:-backup}" in
  backup)
    if is_postgres; then backup_postgres; else backup_sqlite; fi
    ;;
  list)
    list_backups
    ;;
  restore)
    restore_backup "$@"
    ;;
  *)
    echo "Usage: $0 [backup|list|restore /path/to/backup]" >&2
    exit 2
    ;;
esac
