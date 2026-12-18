import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const cases = [
  ['src/app/api/ai-smart-search/route.ts', 'AI_SMART_SEARCH_FAILED'],
  ['src/app/api/admin/reconcile/route.ts', 'RECONCILIATION_FAILED'],
  ['src/app/api/admin/delete-account/route.ts', 'ACCOUNT_OPERATION_FAILED'],
  ['src/app/api/eway-bill/route.ts', 'EWAY_BILL_REQUEST_FAILED'],
  ['src/app/api/analyze-invoice/route.ts', 'INVOICE_ANALYSIS_FAILED'],
  ['src/app/api/analyze-invoice/route.ts', 'PDF_TEXT_EXTRACTION_FAILED'],
  ['src/app/api/razorpay/route.ts', 'PAYMENT_REQUEST_FAILED'],
];

test('sensitive API failures use stable public error codes and safe messages', async () => {
  for (const [path, code] of cases) {
    const source = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert.ok(source.includes(code), path + ' must expose ' + code);
  }
  const sources = await Promise.all([...new Set(cases.map(([path]) => path))].map(path => readFile(new URL('../' + path, import.meta.url), 'utf8')));
  for (const source of sources) {
    assert.doesNotMatch(source, /details:\s*error\?\.message|error:\s*error\.message\s*\|\|\s*'Internal server error'/);
  }
});
