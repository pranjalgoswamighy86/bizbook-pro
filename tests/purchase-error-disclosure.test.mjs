import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('unexpected purchase failures never return raw exception messages', () => {
  const source = readFileSync('src/app/api/purchases/route.ts', 'utf8');
  assert.ok(source.includes("code: 'PURCHASE_REQUEST_FAILED'"));
  assert.doesNotMatch(source, /NextResponse\.json\(\{ error: message \}, \{ status: 500 \}\)/);
});
