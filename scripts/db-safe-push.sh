#!/usr/bin/env bash
# Guarded Prisma schema sync. Back up first; never auto-restore a stale snapshot.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "BizBook Pro — guarded Prisma schema sync"
echo "1/3: Creating and verifying a provider-specific database backup..."
./scripts/db-backup.sh backup

echo "2/3: Applying Prisma schema changes without accepting data loss..."
if ! npx prisma db push --skip-generate; then
  echo "ERROR: Prisma schema sync failed. The verified pre-sync backup was retained."
  echo "No automatic restore was attempted because it could overwrite newer database writes."
  echo "Review the Prisma error and plan any restore as a separate, explicitly confirmed operation."
  exit 1
fi

echo "3/3: Regenerating Prisma Client..."
if ! npx prisma generate; then
  echo "ERROR: Schema sync succeeded but Prisma Client generation failed."
  echo "Do not restore automatically. Repair the client/build issue, then regenerate Prisma Client."
  exit 1
fi

echo "Schema sync and Prisma Client generation completed."
