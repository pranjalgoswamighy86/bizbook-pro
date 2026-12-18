import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('backup exports return stable messages instead of database exception details', () => {
  const source = readFileSync('src/lib/backup-utils.ts', 'utf8');
  assert.ok(source.includes("error: 'This table could not be exported.'"));
  assert.doesNotMatch(source, /error:\s*error instanceof Error\s*\?\s*error\.message/);
});

test('client error boundary never renders raw exception messages', () => {
  const source = readFileSync('src/app/error.tsx', 'utf8');
  assert.doesNotMatch(source, /<pre[^>]*>\{error\.message\}<\/pre>/);
  assert.ok(source.includes('An unexpected error occurred in BizBook Pro.'));
  assert.ok(source.includes('Session cleared. Redirecting to login...'));
  assert.doesNotMatch(source, /Data cleared/);
});
