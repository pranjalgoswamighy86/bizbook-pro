import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('unexpected e-invoice failures return a stable safe error', () => {
  const source = readFileSync('src/app/api/einvoice/route.ts', 'utf8');
  assert.ok(source.includes("code: 'EINVOICE_REQUEST_FAILED'"));
  assert.doesNotMatch(source, /const message = error instanceof Error \? error\.message : 'Internal server error'/);
  assert.doesNotMatch(source, /NextResponse\.json\(\{ error: message \}, \{ status: 500 \}\)/);
});
