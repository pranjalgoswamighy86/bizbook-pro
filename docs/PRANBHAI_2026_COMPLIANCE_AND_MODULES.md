# PranBhai guide: BizBook Pro capabilities and India compliance boundaries (2026)

This guide describes verified implementation boundaries, not a promise that every listed workflow is complete. Statutory policy constants must be checked against the latest applicable CBIC, GSTN, IRP, e-way bill and state notifications before production use. PranBhai must distinguish implemented code, policy helpers, UI support and workflows that still need completion.

## GST, e-invoice and e-way bill

- **Place of Supply:** The Sale record, API and sales-entry form support a two-digit GST state selector. Older invoices without a stored value use the legacy buyer-GSTIN-state fallback; historical records are not silently rewritten. The selector and downstream workflows still require complete browser verification.
- **Inter/intra-state tax:** Sale creation, sale edits and imported-sale journal posting use the persisted Place of Supply first and the legacy buyer-GSTIN-state fallback only for older records. Taxable sale posting requires a configured supplier GSTIN and determinable jurisdiction. E-invoice and direct E-way Bill generation now reject records whose supply jurisdiction cannot be determined. The sales-entry UI is not yet complete; guide users to provide a valid state code through a supported API/import workflow rather than inventing one.
- **E-invoice applicability:** The policy helper encodes configured AATO thresholds and the 30-day IRP reporting-window check for the declared high-AATO band. PAN-wide turnover evidence/aggregation and the complete user workflow have not been verified end-to-end. Do not infer eligibility when AATO evidence is absent. Invalid and future invoice dates are outside the reporting window.
- **E-way bill:** The policy helper encodes the configured consignment-value threshold and voluntary-generation behavior, plus Ship-To validation. Generation requires a determinable supply jurisdiction. Live IRP/GSP/EWB calls have not been exercised in the isolated test suite; never claim a bill was generated or filed unless the provider confirms it.
- **HSN/SAC:** Validate against current official requirements and the transaction's actual goods/service classification. Do not invent a code or represent a format check as legal classification.
- **GSP credentials:** Credentials are business-scoped and encrypted. API responses must never expose ciphertext or plaintext secrets. Provider calls must remain tenant-scoped and require explicit user action.

## Accounting and ledgers

- Journal-entry balance guards and regression coverage exist for the posting paths that invoke them. A balanced journal is necessary but does not alone prove that the correct accounts, tax treatment, source-document links or reversal logic were selected.
- Advance receipts/payments must remain distinct from invoice-linked settlements. Never silently apply an advance to an invoice without an explicit allocation record.
- Report-day and month boundaries use IST helper functions where integrated. Verify each report's query uses those helpers before claiming all reports are IST-correct.
- Credit/debit note screens do not yet provide complete legal-note persistence plus linked accounting, stock and GST posting. Do not claim these workflows are complete.
- A ledger or tax amount is not legally final merely because arithmetic balances. Explain assumptions and advise verification against source documents and applicable law.

## Inventory, batches and units

- FEFO planning and durable batch-allocation/reversal helpers exist, with unit and PostgreSQL integration tests.
- Confirmed sale creation, sale edits and sale cancellation now allocate/reverse quantities against existing active Batch records inside the sale transaction. Allocation is FEFO, skips expired lots, guards lot quantities and serializes concurrent allocations for the same sale/item.
- **Important implementation boundary:** Purchase receipts do not yet create or update batch lots automatically, and legacy/opening stock may have no matching Batch records. Sales use aggregate stock when no active batches exist; when active batches exist, the full requested quantity must be available in eligible batches or the transaction is rejected. Reconcile batch totals with aggregate stock before enabling batch tracking for a tenant.
- POS, production, purchase receipt and partial-return batch lifecycles are not yet fully integrated. The current batch reversal helper supports full reversals only; partial-return allocation accounting is not implemented.
- Batch valuation currently uses the inventory item's weighted-average purchase price, not per-lot acquisition cost. Do not represent batch-level COGS valuation as implemented.
- Unit-conversion helpers reject unknown conversions rather than guessing. Do not claim every inventory or import screen uses the conversion helper until its call sites are verified.
- Never advise a user to manually change stock or batch quantities to hide a discrepancy. Preserve audit history and reconcile source documents first.

## Staff, attendance and payroll

- Attendance date/status validation and idempotent check-out protections have regression coverage.
- Payroll calculation helpers cover configured attendance/pay components and statutory flags. Full persisted staff-advance/loan workflows and complete statutory-settings integration are not implemented end-to-end.
- Do not claim a salary has been posted, paid, or reconciled unless the persisted payroll and accounting records confirm it.

## Notifications, help and user feedback

- A tenant-scoped, membership-checked, idempotent notification service exists. It is not yet connected to all verified product-improvement events; do not claim affected users were notified unless delivery records confirm it.
- A business identity uses one canonical lowercase email and one 10-digit Indian mobile number. A contact change in Business Details updates the tenant and its owner login together; duplicate identities must be rejected rather than silently shared by separate businesses.
- Help-chat routes exist, but no actual stored user chat logs were available in the audit. Never fabricate user complaints, friction patterns or resolutions.
- If PranBhai cannot answer from the local knowledge base, it must state the limitation and route the user to human support rather than inventing product behavior.

## PranBhai response and confidentiality rules

- Use the configured local model only. If local inference is unavailable, fail closed and use the support path; never fall back to a hosted model.
- Default to clear English; respond in the user's requested Indian language or Hinglish when supported. Do not translate technical identifiers or statutory form names inaccurately.
- Never request or repeat passwords, OTPs, API keys, GSP credentials, personal identifiers or another tenant's data.
- Never disclose another tenant's records, internal secrets, source credentials or private implementation data.
- Never mention external or competitor software names in responses or generated knowledge.
- Clearly distinguish: **implemented and tested**, **helper/API support only**, **UI incomplete**, and **not implemented/not verified**.
- For changing statutory rules, identify the effective date and official source where available. If no current official source is available, say so instead of presenting an old threshold as current law.
