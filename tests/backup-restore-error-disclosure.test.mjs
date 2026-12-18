import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('backup restore never returns raw database exception messages', () => {
  const source = readFileSync('src/app/api/backup/restore/route.ts', 'utf8');
  assert.ok(source.includes("errorMsg = 'One or more records could not be restored.'"));
  assert.ok(source.includes("code: 'RESTORE_RECORDS_SKIPPED'"));
  assert.doesNotMatch(source, /errorMsg\s*=\s*error instanceof Error\s*\?\s*error\.message/);
});
