import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cases = [
  ['src/app/api/ai-smart-search/route.ts', 'AI_SMART_SEARCH_FAILED'],
  ['src/app/api/admin/reconcile/route.ts', 'RECONCILIATION_FAILED'],
  ['src/app/api/admin/delete-account/route.ts', 'ACCOUNT_OPERATION_FAILED'],
  ['src/app/api/eway-bill/route.ts', 'EWAY_BILL_REQUEST_FAILED'],
  ['src/app/api/einvoice/route.ts', 'EINVOICE_REQUEST_FAILED'],
  ['src/app/api/analyze-invoice/route.ts', 'INVOICE_ANALYSIS_FAILED'],
  ['src/app/api/analyze-invoice/route.ts', 'PDF_TEXT_EXTRACTION_FAILED'],
  ['src/app/api/razorpay/route.ts', 'PAYMENT_REQUEST_FAILED'],
  ['src/app/api/razorpay/route.ts', 'PAYMENT_PROVIDER_AUTH_FAILED'],
];

test('sensitive API failures use stable public codes and do not serialize raw exception details', () => {
  for (const [path, code] of cases) {
    const source = readFileSync(path, 'utf8');
    assert.ok(source.includes(code), `${path} must expose ${code}`);
  }

  const protectedSources = cases.map(([path]) => readFileSync(path, 'utf8'));
  for (const source of protectedSources) {
    assert.doesNotMatch(source, /details:\s*error\?\.message/);
    assert.doesNotMatch(source, /error:\s*error\.message\s*\|\|\s*'Internal server error'/);
  }

  const payment = readFileSync('src/app/api/razorpay/route.ts', 'utf8');
  assert.doesNotMatch(payment, /details:\s*error\?\.error/);
  assert.doesNotMatch(payment, /const rawErr\s*=\s*error\?\.error\?\.description/);
});
