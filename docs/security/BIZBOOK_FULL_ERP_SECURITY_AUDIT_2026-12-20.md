# BizBook Pro full ERP security and accounting audit (2026-12-20)

Scope: PR 377, branch feat/full-erp-audit-and-pranbhai-upgrade, base main commit 700c945. Static review plus automated scripts. No production database, data or configuration was touched.

## Inventory

| Item | Count |
|---|---|
| API route files (src/app/api/**) | 61 |
| Other route files (src/app/invoice-print) | 1 |
| Other src/app files (pages, layouts, styles) | 9 |
| src/lib files | 86 |
| Prisma models (prisma/schema.prisma) | 40 |
| Raw SQL sites in routes | 6 (all tagged templates; zero Unsafe variants) |

Reproduce: `node scripts/audit-api-surface.mjs` (add `--json` for machine output). Regression test: `tests/api-surface-audit.test.mjs`.

## Tenant-scope method

Tenant identity is never trusted from the client alone. Business routes call requireAuthAndTenant or requireAuthAndRole, which verify the signed session, re-read the user (active, not deleted, session version) and require an active membership row for the requested tenant before any query. Queries then use the verified access.tenantId. Platform routes require an allowlisted email plus platform role. Raw SQL: auth/route.ts (5) and subscription/route.ts (1) use parameterised tagged templates for advisory locks and pre-login email lookups; rate-limit-persistent.ts uses one tagged template. None is tenant-scoped data access.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | invoice-print/[id] accepted any cookie or token value as authentication and loaded any sale by id with no tenant check (cross-tenant invoice read) | Fixed: token verified, membership required, same 404 for foreign sales |
| 2 | Medium | tenants route get, update and update-subscription returned the full Tenant row, including encrypted GSP credential columns | Fixed: omitTenantSecrets on all three responses |
| 3 | Medium | 12 journal postings (expenses, payments, salary, TDS, sale-edit reversal) were not checked by the balance guard | Fixed: createBalancedJournalEntry |
| 4 | Medium | GST split decided from buyer GSTIN state only; no persisted Place of Supply | Fixed additively: Sale.placeOfSupply, historic rows keep the GSTIN fallback |
| 5 | Medium | Day report used UTC day boundaries (IST 00:00-05:30 sales landed on the previous day); dashboard months used server timezone | Fixed: IST windows |
| 6 | Low | tenants action validate is unauthenticated and confirms a tenant id exists (returns id, name, currency, plan only) | Not changed; needs product decision |
| 7 | Low | help-tickets gates on the system-admin email allowlist only, db-admin also checks the role | Not changed; recommend adding the role check |
| 8 | Low | backup/emergency compares the password to a known seeded default to refuse it | Informational |
| 9 | Info | notifications route has no creation action; only help-tickets (system admin) creates reply notifications | Compliant |
| 10 | Info | Local model only; failure creates a support ticket, no hosted fallback | Compliant, test added |

## Fixes and tests

- Accounting: assertJEBalance enforced on every posting path; reversal copies drop zero-amount legacy lines. Advances stay separate from invoice-linked receipts (existing receipt tests retained). Test: security-audit-regressions, je-balance tests.
- GST: gst-compliance-policy.ts covers Place of Supply, PAN-level AATO over 5 crore, 30-day window at 10 crore and above, e-way bill above 50,000 with voluntary generation, optional Ship-To, HSN and SAC. Tests: gst-compliance-policy.test.mjs.
- Inventory: batch-allocation.ts (earliest expiry first, durable BatchAllocation rows, idempotent reversal) and uom-conversion.ts. Tests: unit with fake transaction and a real PostgreSQL integration test.
- Payroll: payroll-calculation.ts (half-day, overtime, advance recovery, provident fund and state insurance flags); attendance monthly summary now returns payableDays, weekOff and overtimeHours.
- Notifications: notification-service.ts (membership-checked, idempotent, in-app links only); no route calls it.
- Migration prisma/migrations/20261220000100_gst_statutory_facts_and_batch_allocations is additive only.

## Limitations (not done)

- FEFO batch allocation is now called inside confirmed sale creation, sale edits and sale deletion/cancellation. Sale aggregate stock and active batch quantities are decremented/restored in the same transaction; allocation uses a PostgreSQL transaction advisory lock and guarded lot updates. Purchase receipts, POS checkout, inventory adjustments, transfers, production and partial returns still do not maintain a complete batch-movement ledger. Do not enable lot tracking on an item until its existing aggregate stock is reconciled to its batch totals. Full reversal is supported; partial-return allocation accounting is not.
- No schema for staff advances or loans; payroll-calculation takes the balance as input.
- No screen yet for entering Place of Supply, Ship-To or AATO; the API accepts them.
- No notification was sent about these changes (it would write production data).
- Statutory constants come from the task statement and the repository changelog; confirm against official notifications.

## Reviewed paths

### API and route files

| Path | Methods | Auth helpers | Tenant membership verified | Raw SQL | Prisma calls |
|---|---|---|---|---|---|
| `src/app/api/accounts/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 16 |
| `src/app/api/admin/delete-account/route.ts` | POST | requireAuth | no (see notes) | 0 | 6 |
| `src/app/api/admin/reconcile/route.ts` | POST | requireAuthAndRole | yes | 0 | 32 |
| `src/app/api/ai-import/chat/route.ts` | POST | requireAuthAndRole + requireAuth | yes | 0 | 1 |
| `src/app/api/ai-import/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 35 |
| `src/app/api/ai-smart-search/route.ts` | POST | requireAuthAndTenant + requireAuth | yes | 0 | 4 |
| `src/app/api/ai-valuation/route.ts` | POST | requireAuthAndTenant + requireAuth | yes | 0 | 9 |
| `src/app/api/analyze-invoice/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 13 |
| `src/app/api/attendance/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 17 |
| `src/app/api/audit/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 8 |
| `src/app/api/auth/route.ts` | POST, GET | requireAuthAndRole + requireAuth | yes | 5 | 56 |
| `src/app/api/auto-backup/route.ts` | POST, GET | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 0 |
| `src/app/api/autocomplete/route.ts` | GET, POST | requireAuthAndTenant + requireTenantRole + requireAuth | yes | 0 | 4 |
| `src/app/api/backup/download/route.ts` | GET | requireAuth | no (see notes) | 0 | 0 |
| `src/app/api/backup/emergency/route.ts` | POST, GET | none | no (see notes) | 0 | 0 |
| `src/app/api/backup/restore/route.ts` | POST | none | no (see notes) | 0 | 0 |
| `src/app/api/backup/route.ts` | POST | requireAuthAndRole + requireAuth | yes | 0 | 12 |
| `src/app/api/bank/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole | yes | 0 | 30 |
| `src/app/api/batches/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 12 |
| `src/app/api/creditors/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 12 |
| `src/app/api/cron/health-monitor/route.ts` | GET | none | no (see notes) | 0 | 5 |
| `src/app/api/cron/imap-scan/route.ts` | GET | none | no (see notes) | 0 | 0 |
| `src/app/api/cron/sms-webhook/route.ts` | GET, POST | none | no (see notes) | 0 | 0 |
| `src/app/api/db-admin/route.ts` | POST | requireAuth | no (see notes) | 0 | 0 |
| `src/app/api/debtors/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 11 |
| `src/app/api/debug-env/route.ts` | GET | requireDebugAccess | no (see notes) | 0 | 0 |
| `src/app/api/debug-smtp/route.ts` | GET | requireDebugAccess | no (see notes) | 0 | 0 |
| `src/app/api/debug/route.ts` | GET, POST | requireDebugAccess | no (see notes) | 0 | 0 |
| `src/app/api/desktop-download/route.ts` | GET | none | no (see notes) | 0 | 0 |
| `src/app/api/einvoice/route.ts` | POST | requireAuthAndTenant + requireTenantRole + requireAuth | yes | 0 | 15 |
| `src/app/api/eway-bill/route.ts` | POST | requireAuthAndTenant + requireTenantRole + requireAuth | yes | 0 | 14 |
| `src/app/api/expenses/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 12 |
| `src/app/api/health/route.ts` | GET | none | no (see notes) | 0 | 0 |
| `src/app/api/help-chat/route.ts` | POST | requireAuthAndTenant + requireAuth | yes | 0 | 2 |
| `src/app/api/help-tickets/route.ts` | POST | requireAuth | no (see notes) | 0 | 10 |
| `src/app/api/inventory/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 24 |
| `src/app/api/invoice-file/route.ts` | GET | requireAuthAndTenant + requireAuth | yes | 0 | 0 |
| `src/app/api/journal-entries/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 11 |
| `src/app/api/ledger/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 5 |
| `src/app/api/notifications/route.ts` | GET, POST | requireAuth | no (see notes) | 0 | 7 |
| `src/app/api/parties/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 36 |
| `src/app/api/payment-proof/review/route.ts` | POST | none | no (see notes) | 0 | 0 |
| `src/app/api/payment-proof/route.ts` | POST, GET | none | no (see notes) | 0 | 0 |
| `src/app/api/payments/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 17 |
| `src/app/api/price-lists/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 24 |
| `src/app/api/products/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 20 |
| `src/app/api/purchases/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 55 |
| `src/app/api/razorpay/route.ts` | POST | requireAuthAndRole | yes | 0 | 17 |
| `src/app/api/receipts/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 9 |
| `src/app/api/repair/route.ts` | POST | requireAuthAndRole + requireAuth | yes | 0 | 3 |
| `src/app/api/reports/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 31 |
| `src/app/api/route.ts` | GET | none | no (see notes) | 0 | 0 |
| `src/app/api/sales/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 60 |
| `src/app/api/save-invoice-file/route.ts` | POST | requireAuthAndTenant | yes | 0 | 0 |
| `src/app/api/settings/gsp-config/route.ts` | GET, POST, DELETE | requireAuthAndRole + requireAuth | yes | 0 | 1 |
| `src/app/api/staff/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 44 |
| `src/app/api/subscription/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 1 | 32 |
| `src/app/api/tds/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 13 |
| `src/app/api/tenants/route.ts` | POST | requireAuthAndTenant + requireAuthAndRole + requireAuth | yes | 0 | 8 |
| `src/app/api/upi-checkout/route.ts` | POST | none | no (see notes) | 0 | 0 |
| `src/app/api/upload-logo/route.ts` | POST | requireAuthAndRole + requireAuth | yes | 0 | 1 |
| `src/app/invoice-print/[id]/route.ts` | GET | requireTenantAccess | yes | 0 | 2 |

### src/app (non-API)

- src/app/app/page.tsx
- src/app/bizbook-page-backup.tsx
- src/app/error.tsx
- src/app/globals.css
- src/app/invoice-print/[id]/route.ts
- src/app/layout.tsx
- src/app/not-found.tsx
- src/app/page.tsx
- src/app/tahigo/page.tsx

### src/lib

- src/lib/ai-import-chunking.ts
- src/lib/ai-import-clarification.ts
- src/lib/ai-import-file-policy.ts
- src/lib/ai-provider-policy.ts
- src/lib/ai-valuation-calculations.ts
- src/lib/api-helpers.ts
- src/lib/auth-fetch.ts
- src/lib/auth.ts
- src/lib/auth/workspace-resolver.ts
- src/lib/auto-backup-client.ts
- src/lib/auto-backup.ts
- src/lib/backup-drive-picker.ts
- src/lib/backup-utils.ts
- src/lib/balance-sheet-utils.ts
- src/lib/barcode.ts
- src/lib/batch-allocation.ts
- src/lib/bizbook-source-index.json
- src/lib/bizbook-source-retrieval.ts
- src/lib/bizbook-system-knowledge.ts
- src/lib/brevo.ts
- src/lib/cron-guard.ts
- src/lib/db-protection.ts
- src/lib/db-soft-delete.ts
- src/lib/db.ts
- src/lib/debug-guard.ts
- src/lib/email.ts
- src/lib/ewb-integration.ts
- src/lib/excel-backup.ts
- src/lib/excel-export.ts
- src/lib/form-keyboard.ts
- src/lib/formulas.ts
- src/lib/free-tier-policy.ts
- src/lib/gl-posting.ts
- src/lib/gsp-config-types.ts
- src/lib/gsp-credential-crypto.ts
- src/lib/gsp-credentials.ts
- src/lib/gsp-response-policy.ts
- src/lib/gst-compliance-policy.ts
- src/lib/gst-utils.ts
- src/lib/help-chat-trigger.ts
- src/lib/help-knowledge.ts
- src/lib/imap-scraper.ts
- src/lib/indian-language-policy.ts
- src/lib/inventory-opening-stock-accounting.ts
- src/lib/invoice-templates.ts
- src/lib/irp-integration.ts
- src/lib/ist-date.ts
- src/lib/je-balance.ts
- src/lib/local-llm-sse.ts
- src/lib/master-mobile.ts
- src/lib/multi-ai.ts
- src/lib/notification-service.ts
- src/lib/offline-api.ts
- src/lib/offline-db.ts
- src/lib/opening-balance-accounting.ts
- src/lib/optimistic-lock.ts
- src/lib/otp/dispatcher.ts
- src/lib/payroll-calculation.ts
- src/lib/payroll-validation.ts
- src/lib/pdf-import-policy.ts
- src/lib/production-valuation.ts
- src/lib/purchase-inventory-cost.ts
- src/lib/rate-limit-db.ts
- src/lib/rate-limit-persistent.ts
- src/lib/rate-limit-policy.ts
- src/lib/rate-limit.ts
- src/lib/rbac/enforce-v2.ts
- src/lib/receipt-accounting.ts
- src/lib/reconciliation-engine.ts
- src/lib/registration-policy.ts
- src/lib/sale-finalization.ts
- src/lib/sms-text.ts
- src/lib/sms.ts
- src/lib/stock-line-validation.ts
- src/lib/subscription-plans.ts
- src/lib/subscription-wallet.ts
- src/lib/system-admin.ts
- src/lib/tds-accounting.ts
- src/lib/tenant-public.ts
- src/lib/totp.ts
- src/lib/uom-conversion.ts
- src/lib/utils.ts
- src/lib/version.ts
- src/lib/whatsapp-otp.ts
- src/lib/whatsapp/meta-cloud.ts
- src/lib/xml-export.ts

### Schema

- prisma/schema.prisma
