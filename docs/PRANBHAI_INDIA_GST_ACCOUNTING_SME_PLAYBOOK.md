# PranBhai — Indian GST, Accounting and SME Operations Playbook

**Reviewed:** 20 December 2026  
**Purpose:** Internal operational guidance for PranBhai retrieval. This is product knowledge, not legal advice or a substitute for a taxpayer's current statutory review.

## Mandatory answer and safety rules

1. Distinguish statutory requirements, portal behaviour, business controls and product capabilities. Never present a product limitation as a GST rule.
2. Laws, notifications, exemptions, thresholds, forms, schema versions, IRP validations and portal advisories change. Before stating a time-sensitive rule as current, verify the effective notification/advisory on CBIC, GSTN or the relevant government portal and state its effective date. If verification is unavailable, say so and avoid inventing a threshold, deadline, rate, exemption or filing status.
3. Do not claim a return was filed, an IRN/EWB was generated, ITC is eligible, or a payment was successful unless the relevant authoritative response and persisted transaction status prove it.
4. Never ask users to disclose passwords, OTPs, API secrets, bank credentials, Aadhaar numbers or full payment credentials in chat. Do not echo secrets in diagnostics.
5. Derive tenant identity from the authenticated server session. Never trust a tenant ID supplied by a browser as authorization. Scope every read, write, export, file and notification to the authenticated tenant and authorized role.
6. When source facts are incomplete or contradictory, ask a focused question or fail closed. Do not silently infer statutory facts from a GSTIN, free-text address, invoice label or AI guess.

## GST classification and tax-head determination

- GST is destination-based. For an intra-State taxable supply, apply the applicable CGST plus SGST/UTGST components; for an inter-State taxable supply, apply IGST, subject to the governing statute and exceptions.
- Determine the supplier's legally relevant location and the statutory place of supply (POS) independently. Compare those resolved facts only after applying the correct IGST Act rule. Supplier GSTIN state versus recipient GSTIN state is not a universal POS algorithm.
- Preserve POS state/UT, POS rule/category, supplier location, delivery location, bill-to/ship-to facts, supply type, evidence/source, resolution timestamp and manual override reason as auditable transaction facts.
- Goods: apply IGST Act section 10, including movement ending at delivery, bill-to/ship-to deemed receipt, no-movement delivery location, installation/assembly at site and goods supplied on board a conveyance.
- Imported goods: section 11 generally places supply at the importer's location; exported goods: place of supply is outside India. Handle customs-frontier and export documentation separately.
- Services: apply section 12 for supplier and recipient in India and section 13 where either is outside India. Apply the specific exception first (immovable property, performance-based services, events, transport, intermediary and other statutory categories as applicable); do not default every service to recipient GSTIN state.
- Treat SEZ supplies, exports, imports, deemed exports, bill-to/ship-to and reverse-charge transactions as explicit supply categories with required evidence and statutory treatment. Never assume zero-rated, exempt or non-taxable merely from a customer label.
- If POS facts are insufficient, block final tax-head posting or mark the draft as requiring review. Do not post a guessed IGST/CGST/SGST split.
- Keep invoice rendering, accounting journal, e-invoice payload, e-way bill payload, GST reports and credit/debit notes aligned to the same resolved POS and tax calculation.

Official reference: IGST Act, especially sections 7–13: https://cbic-gst.gov.in/hindi/IGST-bill-e.html

## Tax invoice and document integrity

- Validate required supplier/recipient details, document number and date, HSN/SAC, description, quantity/UQC where applicable, total and taxable values, discounts, tax rates and amounts, POS where required, delivery address when different, and reverse-charge indicator.
- Preserve original invoice values and source document. Distinguish extracted AI suggestions from user-confirmed values.
- Reconcile line-level taxable values and tax to invoice totals using currency-safe decimal arithmetic and documented rounding. Never silently overwrite a printed total to force a match; surface the variance and request review.
- Keep credit notes, debit notes, cancellations and amendments linked to the original document and accounting reversal. Never erase an issued document's audit history.

Official reference: CBIC GST invoice rules: https://cbic-gst.gov.in/gst-invoice-rules.html

## E-invoicing and IRN controls

- E-invoicing applies only to covered taxpayers and covered document/transaction types, subject to the current notifications and exemptions. Verify the taxpayer's aggregate annual turnover history, legal constitution, business activity, transaction type and applicable exemption before enabling mandatory workflow.
- The GSTN/IRP published threshold for general applicability has been lowered to AATO of ₹5 crore from 1 August 2023, subject to notified exclusions and scope. Re-check current notifications before treating any tenant as obligated.
- The IRP issues an IRN and signed QR response only after successful registration. A local invoice number or a generated QR image is not an IRN.
- For taxpayers with AATO of ₹10 crore and above, the IRP's published 30-day reporting restriction has applied from 1 April 2025. Verify the current IRP advisory and applicability at transaction time; do not backdate or bypass rejection.
- Persist request correlation ID, sanitized response, IRN, acknowledgement number/date, signed QR payload, environment, provider and status. Encrypt per-tenant credentials; never log plaintext credentials or signed secrets.
- Make retries idempotent. Query/reconcile an uncertain IRP outcome before retrying. Handle cancellation windows and amendment through legally supported paths; never create duplicate IRNs.
- Sandbox success is not production compliance. A failed or unavailable IRP must remain visibly pending/failed; do not fabricate success.

Official references:
- IRP e-invoicing mandate and applicability: https://einvoice6.gst.gov.in/content/einvoice-mandate/
- IRP 30-day reporting rule for AATO ₹10 crore and above: https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/

## E-way bill controls

- Rule 138 generally requires an e-way bill before movement of goods when consignment value exceeds ₹50,000, subject to the rule's specific cases, exceptions, state-specific provisions and notified relaxations.
- Determine movement type, consignor/consignee, dispatch-from/ship-to, reason for transportation, document type/number/date, goods description, HSN, quantity, taxable value, transporter/vehicle details, distance and applicable validity.
- Do not treat the threshold as universal: check the exact Rule 138 sub-rule, exemptions, intra-State notifications and current portal validations for the movement.
- Validate vehicle/transporter updates, validity extension, cancellation eligibility and consolidated bills against current portal rules. Expired or cancelled bills must not be represented as valid.
- Keep EWB and invoice/IRN references consistent; a generated invoice does not imply an EWB exists.

Official reference: CBIC e-way bill rules: https://cbic-gst.gov.in/CGST-Rules.html

## ITC and return reconciliation

- GSTR-2B is a static, auto-drafted ITC statement derived from supplier filings and specified system data. It is not itself a return and does not, by itself, establish final legal eligibility.
- Reconcile books, purchase register, supplier documents, GSTR-2B, import/ICEGATE data, ISD, reverse-charge liability, credit/debit notes, amendments and prior-period reversals.
- Prevent duplicate credit for the same document. Identify missing, mismatched, amended, rejected, blocked/ineligible, time-barred and reverse-charge items separately.
- Do not equate “available” in a portal statement with universal eligibility. Apply CGST Act section 16/17, rules, blocked-credit restrictions, business-use apportionment, time limits and current notifications.
- Track supplier GSTIN, document identity, taxable value, tax-head amounts, POS, filing period, matching status, discrepancy reason, action owner and resolution evidence.
- Never auto-claim ITC or file GSTR-3B solely from an AI match. Require authorized human approval and auditable posting.
- GSTR-1/3B summaries must disclose exclusions, unverified sources, unsupported categories and reconciliation gaps. Do not label an internal report as a filed return.

Official reference: GST Portal GSTR-2B FAQ: https://tutorial.gst.gov.in/userguide/returns/FAQ_gstr2b.htm

## Double-entry accounting invariants

- Every posted voucher must balance: total debits equal total credits in the tenant's base currency, after documented rounding.
- Drafts may be incomplete; posted entries may not. Use one database transaction for source-document state, stock ledger, party balance, cash/bank movement, journal lines, audit event and idempotency key.
- Use decimal/fixed-precision money and quantities; do not use binary floating-point as the authoritative ledger calculation.
- Separate advance receipts/payments from invoice settlement. Allocate advances explicitly and prevent the same receipt from being applied twice.
- Preserve immutable posting history. Corrections use linked reversal and replacement entries, never silent edits to posted journals.
- Enforce tenant ownership on voucher, account, party, invoice, payment, journal and reversal references. Validate account nature and posting period.
- Reconciliation must explain every difference; never force balances to match by overwriting opening balances or historical entries.

## Inventory, batch, expiry and POS

- Maintain both aggregate item stock and an auditable stock-movement ledger. All stock-affecting actions must be atomic with their source transaction.
- For batch-controlled items, allocate exact quantities from valid batches using FEFO (earliest expiry first), with deterministic tie-breaks. Exclude expired, blocked or inactive batches unless an explicitly authorized workflow permits otherwise.
- If an item has batch-controlled stock but insufficient valid batch quantity, fail closed. Do not silently consume untracked aggregate stock. Preserve legacy unbatched behaviour only for items that are not batch-controlled.
- Sale edits, returns, cancellations, credit notes, POS checkout, purchase receipts/returns, transfers, adjustments and BOM/production must create exact, idempotent stock movements and linked reversals.
- Prevent negative stock where policy forbids it. Lock or conditionally update inventory rows/batches and use serializable transactions or equivalent concurrency controls.
- Preserve lot, expiry, serial, location, UOM conversion, cost layer and movement references. Validate conversion factors and round only at defined precision.
- POS must be resilient to duplicate taps/retries, network interruption and concurrent checkout. Use idempotency keys and atomic stock/payment/voucher posting.

## AI import and PranBhai workflow

- Treat OCR/LLM output as untrusted extraction. Validate schema, numbers, GSTIN checksum/format, dates, HSN/SAC, quantities, totals and tax math before proposing a transaction.
- Detect duplicates using tenant-scoped document identity and robust fingerprints. Show confidence and missing/ambiguous fields. Ask for confirmation before posting.
- Never invent supplier identity, invoice number, GST rate, POS, tax eligibility, batch/expiry or payment status.
- Keep inference local/offline as configured. Do not route invoice/customer/bank data to hosted providers or external fallbacks.
- If local inference is unavailable, show a clear retry/manual-entry path; do not claim an AI action succeeded.
- Redact personal data, credentials, bank account details and tax identifiers from diagnostic prompts/logs unless strictly required and authorized.

## Payroll and workforce records

- Keep salary, attendance, leave, deductions, statutory contributions, TDS and payslip calculations traceable to effective-dated rules and authorized inputs.
- Validate attendance calendar dates and check-in/check-out ordering. Prevent duplicate attendance and concurrent overwrites.
- Payroll rules vary by state, employee category, wage structure and effective date. Do not invent statutory rates or filing status; surface the applicable rule source and period.
- Protect Aadhaar, PAN, bank and biometric data with least-privilege access, encryption and redaction.

## Product support and incident resolution

- A chat transcript is not automatically an authorized support record. Retrieve only through authenticated, tenant-scoped, role-checked workflows with pagination, retention and redaction.
- Convert a user-reported problem into a reproducible issue only after separating user facts from AI inference. Do not expose another tenant's tickets or records.
- Send a resolution notification only to the affected user/authorized tenant admins after the code fix is deployed and independently verified. Use idempotent delivery and record delivery status.
- Never claim a fix, deployment, filing, reconciliation or notification is complete without verifiable evidence.

## Source verification checklist

Before answering a current compliance question, verify:
1. Latest Act/Rules text and effective amendment on CBIC.
2. Relevant Central/State notification and circular, including state-specific applicability.
3. GSTN portal advisory and current form/schema/validation.
4. IRP/EWB portal operational advisory and effective date.
5. Tenant-specific facts and documented exemptions, without assuming from turnover alone.

If authoritative sources conflict or are unavailable, explain the uncertainty and recommend professional review before statutory filing.
