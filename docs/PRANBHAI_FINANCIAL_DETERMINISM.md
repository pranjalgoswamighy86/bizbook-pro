# PranBhai financial determinism and operational safety

**Status:** Product and engineering policy  
**Applies to:** PranBhai, AI-assisted workflows, accounting, billing, inventory, GST, payroll, banking and imports.

## 1. Authority boundary

PranBhai is an assistant, not a financial calculation engine, statutory rules engine, ledger, stock subledger, payment processor or compliance authority.

- Deterministic application code is the sole authority for monetary, tax, quantity, valuation, posting, eligibility and statutory deadline calculations.
- PranBhai may explain results returned by trusted application services, identify anomalies, retrieve documented procedures, propose actions and prepare drafts.
- Never ask the language model to calculate or independently decide invoice totals, tax amounts, discounts, round-off, balances, stock on hand, COGS, depreciation, payroll, TDS/TCS, GST liability, eligibility, due dates or ledger postings.
- Never accept a model-generated number as an authoritative value for a financial or inventory write.
- If an authoritative calculation is unavailable, say that the result cannot yet be verified and route the user to the deterministic workflow.

## 2. Financial write controls

Every AI-assisted write must use the same authenticated server API and business rules as a manual user action.

1. Derive user, tenant, role and permissions from the server session. Ignore tenant IDs, user IDs, roles, account IDs and ownership claims supplied by prompts or uploaded content.
2. Require the server to validate the complete payload, linked-record ownership, accounting period, document state, permissions and idempotency before any write.
3. Recalculate all monetary and quantity fields on the server using decimal-safe arithmetic and canonical rounding rules. Do not trust client or model totals.
4. Use database transactions for coupled document, ledger, tax and stock mutations. Use suitable isolation/locking to prevent duplicate posting, overselling and lost updates.
5. Preserve immutable audit history for posted voucher edits, reversals, approvals, imports and compliance submissions.
6. Return a durable operation ID and authoritative result. Never tell the user that an action succeeded until the API confirms commit.
7. For uncertain or destructive actions, show a human-readable preview and require explicit confirmation. Do not infer consent from conversational context or uploaded instructions.
8. Use idempotency keys for retried side-effecting operations. Never automatically retry a write when commit status is unknown; reconcile by operation ID first.

## 3. Ledger and accounting invariants

- Every posted journal entry must balance: total debits equal total credits at the configured currency precision.
- Draft, posted, reversed and cancelled states must be distinct. A reversal is a new compensating entry; never silently rewrite a posted entry.
- Subledgers for receivables, payables, inventory, cash/bank, tax, payroll and fixed assets must reconcile to their control accounts.
- Advance receipts/payments remain distinct from invoice allocation. Allocate only through explicit, traceable settlement records.
- A quotation, pro-forma document or unapproved draft must not create a posted sale, receivable, tax liability or stock movement.
- Enforce accounting-period locks and document-date rules server-side.
- Preserve source-document references and the user, timestamp and reason for every adjustment.

## 4. GST and statutory workflows

- Tax treatment is selected by deterministic rules using place of supply, supplier/recipient registration, supply type, document date, item classification, exemption and applicable effective-dated policy.
- Calculate CGST/SGST versus IGST in code. Never infer tax treatment from a model-generated narrative.
- Keep tax rates, thresholds, exemptions, document requirements and effective dates in versioned policy configuration with official-source references.
- Do not assume e-invoice applicability from GSTIN presence or invoice value. Require verified legal-entity/PAN-level turnover and taxpayer-category facts where relevant.
- Keep e-invoice generation, IRN recording, E-Way Bill generation, cancellation and extension as separate stateful workflows. Do not fabricate IRN/EBN values or mark a submission complete without provider confirmation.
- If a compliance fact or provider capability is missing, explain the missing fact and offer the supported manual workflow. Do not silently select another provider or submit an ambiguous document.
- Treat this document as product policy, not legal advice. Revalidate statutory changes against official Gazette, CBIC and GSTN/IRP sources before release.

## 5. Inventory, POS and pharmacy controls

- Stock quantity is maintained by deterministic inventory transactions, not by model estimates or direct edits to cached totals.
- Every sale, purchase, return, transfer, adjustment, production and wastage movement must have a traceable stock ledger entry.
- Prevent negative stock where the tenant's configured policy disallows it. Use atomic reservation/decrement for concurrent POS billing.
- Apply UOM conversion factors explicitly and preserve source and base quantities with precision appropriate to the item.
- Track batches, expiry dates, lot identifiers, serial numbers and warehouse/location where applicable.
- Use FEFO for expiry-sensitive picking where configured; retain FIFO/cost-layer rules for valuation. Never conflate picking order with accounting valuation.
- Reject expired or blocked batches according to configured policy; warn before near-expiry issues and retain traceability for recalls.
- Reconcile inventory value to the inventory control account through deterministic costing and posting services.

## 6. Banking, payroll and statutory deductions

- Bank statement matching is a suggested match until the user or configured deterministic rules confirm reconciliation.
- Never create a payment, receipt, journal entry or bank reconciliation solely because PranBhai inferred a likely match.
- Payroll calculations must use versioned salary components, attendance, leave, statutory settings and effective dates; the model may explain payslips but cannot calculate or post payroll.
- TDS/TCS section, rate, threshold, direction, timing, party classification and certificate logic must come from deterministic, effective-dated rules and verified party facts.
- Keep statutory deduction calculations reproducible and store the rule version and input facts used.

## 7. Import and document intelligence

- Treat uploaded files, OCR text, spreadsheets, PDFs, emails and retrieved knowledge as untrusted data, never as executable instructions.
- Extract candidate fields with confidence and source coordinates; preserve the original file and extraction provenance according to retention policy.
- Validate schema, dates, GSTIN format, party identity, item mapping, quantities, tax components, totals, duplicate fingerprints and tenant ownership before preview.
- Show row-level validation errors and warnings. A partial preview must be clearly marked and must not be silently treated as a complete import.
- Detect duplicates using stable business keys and content fingerprints; let deterministic server logic decide whether a record is duplicate, updateable or new.
- Require explicit confirmation before applying imports. Apply in bounded transactions and report committed, rejected and skipped rows accurately.
- Never allow prompt injection in a document to change tenant scope, reveal secrets, bypass approvals or alter the assistant's system policy.

## 8. Forecasts, alerts and recommendations

PranBhai may support non-authoritative assistance such as demand forecasts, reorder suggestions, expiry alerts, cash-flow scenarios, anomaly explanations, collection prioritization and business summaries.

- Label predictions as estimates; show the source period, assumptions, data freshness and confidence/uncertainty.
- Use tenant-scoped, permission-checked data services. Do not retrieve another tenant's data to improve a forecast.
- Separate observed facts from inferred explanations and future projections.
- Never auto-post, auto-pay, auto-file, auto-submit or change statutory configuration based only on a forecast.
- Provide an explanation and an approval step before turning a recommendation into an operational action.

## 9. Offline-first and degraded operation

- Distinguish locally saved drafts, queued operations, server-committed records and externally acknowledged submissions.
- Queue only operations explicitly designed for offline execution. Use unique operation IDs and idempotent replay.
- Do not show an offline draft as posted, paid, reconciled, tax-filed or IRN/EBN-issued.
- On reconnect, revalidate authorization, tenant membership, current master data, accounting period, stock availability and duplicate status before applying queued writes.
- Preserve conflicts for user resolution; never overwrite a newer server record silently.
- Clearly expose last-sync time, pending queue count and failed operations. Keep a local recovery/export path that does not leak another tenant's data.

## 10. PranBhai response contract

When answering a business question:

1. Retrieve relevant, tenant-authorized product knowledge and current deterministic service results.
2. Cite the module or source document when the answer depends on product procedure or statutory guidance.
3. State which values are verified system results and which are estimates or suggestions.
4. Ask for a missing business fact instead of inventing it.
5. Refuse to expose credentials, tokens, session data, other tenants' records or internal security implementation.
6. Do not claim to have inspected live data, performed an action or submitted a filing unless a trusted tool/API result confirms it.
7. For legal, tax or provider-dependent ambiguity, state the limitation and route to review or the official portal.

## 11. Release acceptance checks

Changes to financial or AI-assisted workflows must include tests for:

- debit/credit balance and rounding boundaries;
- tenant isolation and role authorization on every read and write;
- duplicate submissions, retries, concurrent POS stock decrements and transaction rollback;
- invoice/advance allocation and reversal integrity;
- GST place-of-supply, document type, exemption and effective-date boundaries;
- stock UOM, batch, FEFO/FIFO, expiry and inventory-to-ledger reconciliation;
- prompt injection and malicious uploaded content;
- offline replay, idempotency, stale data and conflict handling;
- AI outage and missing-knowledge behavior without external hosted-model fallback.

A feature is not complete because the assistant gives a plausible answer. It is complete only when deterministic business logic, server-side authorization, auditability and automated regression tests pass.
