# India GST compliance change register

**Last verified:** 20 December 2026  
**Purpose:** Versioned reference for BizBook Pro's local assistant, pre-save checks and future statutory configuration.  
**Important:** This is an implementation reference, not legal or tax advice. Eligibility and exceptions must be validated against the current notification, GST portal enablement status and the taxpayer's facts. Never infer a tenant's statutory applicability only from its invoice total or a GSTIN format check.

## Effective now: e-invoice applicability and reporting

### E-invoice turnover threshold

The notified e-invoice turnover threshold is aggregate annual turnover (AATO) of **₹5 crore or more** in any preceding financial year from FY 2017-18 onwards, effective 1 August 2023 under Notification No. 10/2023-Central Tax. Applicability is assessed at PAN level across the taxpayer's GST registrations, not independently by looking only at the current invoice or one GSTIN's turnover. The notified person classes and exemptions must still be evaluated; turnover alone is not a complete eligibility decision.

**Product requirements**
- Store versioned turnover history and statutory applicability facts at the correct PAN/legal-entity scope, with tenant access controls.
- Represent notified-person type and statutory exclusions explicitly. Do not hard-code "GSTIN present = e-invoice required".
- Provide a reviewable applicability result with the rule version, effective date, source and facts used.
- Keep manual IRN recording and JSON preparation available as controlled workflows where permitted; do not silently claim that an IRN was issued.

### 30-day reporting restriction

From 1 April 2025, taxpayers with AATO of **₹10 crore or more** must report invoices, credit notes and debit notes to an IRP within 30 days of the document date. The IRP rejects reporting outside the allowed period.

**Product requirements**
- The rule needs historical PAN-level AATO facts, document type and document date.
- Calculate the reporting window from the document date, not upload time or the current date.
- Pre-save / pre-submit warnings should explain the deadline and block or warn only when the configured facts establish applicability.
- Do not treat every tenant as subject to the ₹10 crore restriction without turnover evidence.

## Effective 1 January 2027: e-invoice scope amendment

CBIC Notification No. **04/2026-Central Tax**, dated 26 October 2026, amends the first paragraph of Notification No. 13/2020-Central Tax under CGST Rule 48(4). From 1 January 2027, the described scope includes:
1. Supply of goods or services or both to a registered person.
2. Supply of goods or services or both for exports.
3. Supply of goods or services or both received from an unregistered person where tax is payable by the recipient on reverse charge basis.
4. Import of services.

The new supply-type identifiers are **RCMDOM** for recipient-generated self-invoices for specified domestic supplies received from unregistered persons, and **RCMIMP** for recipient-generated self-invoices for imports of services. GSTN's 17 November 2026 advisory states that eligible taxpayers may voluntarily generate IRNs for these types from 15 December through 31 December 2026 (for documents dated 15 December 2026 or later); the mandatory effective date is 1 January 2027. Sandbox support is available on the authorised IRPs. Production submission must use genuine transactions only.\n\nThe amendment changes the described categories of supplies. Do not infer that every RCM transaction or every import automatically requires an IRN: the applicability of the notified person, statutory invoice/document issuer, underlying reverse-charge treatment, exclusions and other conditions still need to be assessed. In particular, distinguish a supplier tax invoice from a recipient-issued self-invoice/document where the underlying law requires one.

**Product requirements**
- Model supply category, supplier registration status, recipient liability under reverse charge, import-of-services status, document issuer and statutory document type as distinct fields.
- Use an effective-dated rule configuration, so transactions before 1 January 2027 retain the prior rule version.
- Validate that the correct party/document is being reported. Do not generate or attach an IRN to a document merely because it is an RCM or import transaction.
- Retain the source notification and the decision facts with the compliance result for later audit.

## Implementation status — RCM self-invoice readiness (20 December 2026)

The current e-invoice API builds sales-side B2B payloads and records supplier-issued IRNs on ordinary purchase invoices. It does **not** yet implement recipient-generated RCMDOM or RCMIMP self-invoice creation or IRP submission. The current Purchase model does not capture the required supplier-registration status, reverse-charge category, import-of-services classification, recipient document issuer/type, or the linked self-invoice lifecycle. The ordinary purchase action therefore remains supplier-IRN-only.

The API now returns `RCM_SELF_INVOICE_NOT_SUPPORTED` with HTTP 501 when a caller explicitly requests `documentPurpose=RCM_SELF_INVOICE` or `supplyType=RCMDOM|RCMIMP`. This is an intentional fail-closed guard, not feature completion. Do not label these workflows as supported until the schema, purchase UI, tax/journal treatment, IRP payload mapping, idempotency, audit trail, cancellation rules and tenant-isolated tests are implemented and verified end-to-end.

Before enabling the feature, require evidence for: taxpayer/PAN-level e-invoice applicability and exclusions; domestic unregistered-supplier status or import-of-services status; recipient's reverse-charge liability; statutory document issuer and document type; effective-date handling; correct tax and ITC accounting; IRP schema/version and provider sandbox validation. Never infer any of these facts solely from a missing GSTIN.

Primary source: GSTN advisory dated 17 November 2026: https://cgstcustvmzone.gov.in/subject-advisory-on-implementation-of-e-invoicing-for-rcm-domestic-supplies-rcmdom-and-import-of-services-rcmimp-with-effect-from-1st-january-2027-2/

## Effective 1 January 2027: E-Way Bill number formats

GSTN's 4 November 2026 advisory announces these numbering-format revisions from **1 January 2027**:

| Document | Existing format through 31 December 2026 | Revised format from 1 January 2027 |
|---|---:|---:|
| E-Way Bill number | 12 numeric digits | 14 numeric digits |
| Consolidated E-Way Bill number | 10 numeric digits | 11 numeric digits |

The GSTN E-Way Bill API developer portal's 21 November 2026 release notes state that the revised lengths are available in the new E-Way Bill 2 and E-Invoice 2 sandbox APIs. The November 4 advisory says sandbox details will be released for testing. Production use must follow the actual effective date and the endpoint/instance selected for the tenant.

**Product requirements**
- Preserve existing 12-digit EWB and 10-digit consolidated EWB references as historical identifiers.
- Accept the appropriate number lengths according to document type, effective date and selected API instance; do not globally replace or rewrite existing records.
- Keep EWB number and consolidated EWB number as separate validated types. Do not apply the EWB length to a consolidated number.
- Test old and new values through UI forms, API routes, exports, imports, search, audit logs and database storage before 1 January 2027.
- Ensure manual EWB entry accepts only formats supported by the selected service and shows the correct validation message.

## Effective now: Metro Rail transport mode

CBIC Notification No. **05/2026-Central Tax**, dated 26 October 2026, brought Metro Rail within Rule 138(2A) of the CGST Rules with effect from **1 November 2026**. GSTN's 20 November 2026 advisory states that the Metro Rail option is available to web users in production, while API availability was released to the E-Way Bill 2 sandbox for integration testing; API production rollout is to be announced separately.

The GSTN master-code list identifies **Transportation Mode code 6** for Metro Rail. A Transport Document Number is mandatory when Metro Rail is selected.

**Product requirements**
- Keep Metro Rail distinct from ordinary Rail; do not reuse the Rail code or its railway-receipt validation.
- Validate the Transport Document Number whenever Metro Rail is selected.
- Enable the mode in manual/web workflows only where the selected workflow can lawfully submit it.
- Do not send Metro Rail through a production GSP/API integration until that provider confirms production support; sandbox availability is not production authorization.
- Preserve the exact transport mode and transport-document metadata in the EWB record and audit trail.

**Primary sources**
- GSTN, Advisory: Introduction of Metro Rail as an Additional Mode of Transport in the E-Way Bill System, 20 November 2026: https://docs.ewaybillgst.gov.in/Documents/ewb_metrorail_advisory.pdf
- GSTN E-Way Bill API Developer Portal, Master Codes List (Transportation Mode code 6): https://docs.ewaybillgst.gov.in/apidocs/master-codes-list.html
- GSTN E-Way Bill API Developer Portal, Release Notes (21 November 2026): https://docs.ewaybillgst.gov.in/apidocs/release-notes.html

## E-Way Bill validity extension API contract

The GSTN/NIC EXTENDVALIDITY request requires `ewbNo`, current `fromPlace`, numeric `fromState`, six-digit `fromPincode`, positive `remainingDistance`, `extnRsnCode`, `extnRemarks`, and `transMode`. It also accepts vehicle and transport-document data.

- Allowed reason codes in the current NIC master: 1 (natural calamity), 2 (law and order), 4 (transshipment), 5 (accident), 99 (others). Confirm provider master mappings before any rule update.
- NIC status mapping: modes 1–4 use `consignmentStatus: "M"` and blank `transitType`; mode 5 uses `consignmentStatus: "T"` and requires `transitType` R/W/O.
- Road movement requires a vehicle number; Rail, Air, Ship and Metro Rail require transport-document number/date. A vehicle number remains optional for non-road modes where the selected provider permits it. Validate against NIC vehicle formats.
- Date-only input is validated as a real calendar date and serialized to DD/MM/YYYY.
- Metro Rail extension code 6 stays on manual portal workflow until production API support is confirmed for the tenant's selected provider.
- The extension window is 8 hours before through 8 hours after the current expiry. Do not reject a valid request merely because the expiry instant has passed within this window.
- Remaining distance cannot exceed the original journey distance. Preserve that original distance when updating the EWB.
- Keep an already EXTENDED EWB active for further extension/cancellation while valid.

Source: GSTN/NIC Extend Validity API schema and release notes:
https://docs.ewaybillgst.gov.in/apidocs/version1.03/extend-validity.html
https://docs.ewaybillgst.gov.in/apidocs/release-notes.html

## Rules-engine design principles

- Rules must be versioned by effective-from / effective-to dates and a traceable official source.
- Determine applicability from tenant-authorized legal-entity, PAN/GSTIN, turnover-history, supply/document and exemption facts; never use another tenant's facts.
- Keep statutory rules separate from provider/API capabilities. A sandbox feature is not proof that a production endpoint has adopted it.
- Prefer server-side shared policy functions over duplicated UI constants. The UI may preview warnings, but the server must repeat decisive validations before save or submission.
- A changed rule should add boundary tests for the day before and day of its effective date, applicable and excluded taxpayers, each document type, manual and API paths, and old-format records.
- If a required fact is unavailable or ambiguous, ask the user to configure or confirm it; do not guess, fabricate turnover, assume eligibility, or silently issue a compliance result.

## Primary sources

0. GSTN, advisory on RCMDOM / RCMIMP recipient-generated self-invoices, 17 November 2026: https://cgstcustvmzone.gov.in/subject-advisory-on-implementation-of-e-invoicing-for-rcm-domestic-supplies-rcmdom-and-import-of-services-rcmimp-with-effect-from-1st-january-2027-2/\n1. CBIC, Notification No. 04/2026-Central Tax, 26 October 2026, effective 1 January 2027: https://egazette.gov.in/WriteReadData/2026/277451.pdf
2. GSTN, Revision in E-Way Bill and Consolidated E-Way Bill Numbering Formats w.e.f. 1 January 2027, 4 November 2026: https://docs.ewaybillgst.gov.in/Documents/ewb_no_14digits_advisory.pdf
3. GSTN E-Way Bill API developer portal, Release Notes (21 November 2026): https://docs.ewaybillgst.gov.in/apidocs/release-notes.html
4. IRP, E-Invoicing Mandate and applicability timeline: https://einvoice6.gst.gov.in/content/einvoice-mandate/
5. IRP, revised 30-day reporting restriction for taxpayers with AATO of ₹10 crore and above: https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
6. GSTN advisory on the 30-day reporting restriction: https://services.gst.gov.in/services/advisoryandreleases/read/543

## Review discipline

Review this register against official Gazette notifications, GSTN portal announcements and API release notes before each statutory release. A newer official amendment supersedes this register. Never let the local assistant present this document as a substitute for current legal review.


## E-Way Bill transport mode code correction — 18 December 2026

BizBook Pro stores transport mode as a semantic value and converts it to the NIC E-Way Bill master code only when constructing an API payload. This avoids coupling persisted business records to external numeric codes and preserves legacy values already stored by earlier releases.

| Mode | NIC master code |
|---|---:|
| Road | 1 |
| Rail | 2 |
| Air | 3 |
| Ship | 4 |
| In transit | 5 |
| Metro Rail | 6 |

Transport document number is mandatory for Rail, Air, Ship, and Metro Rail; Road permits a vehicle number without a transport document number. Metro Rail is available in the UI for manual and sandbox workflows. When a production GSP is configured, BizBook Pro routes Metro Rail generation to manual portal submission until that provider confirms production API support. The code mapping alone is not authorization to submit Metro Rail through a production provider.

Primary source: GSTN E-Way Bill API documentation, Generate E-Way Bill schema and transport-mode enum: https://docs.ewaybillgst.gov.in/apidocs/version1.03/generate-eway-bill.html
