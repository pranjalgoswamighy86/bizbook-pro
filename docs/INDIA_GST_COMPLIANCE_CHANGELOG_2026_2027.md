# India GST compliance change register

**Last verified:** 15 December 2026  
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

The amendment changes the described categories of supplies. Do not infer that every RCM transaction or every import automatically requires an IRN: the applicability of the notified person, statutory invoice/document issuer, underlying reverse-charge treatment, exclusions and other conditions still need to be assessed. In particular, distinguish a supplier tax invoice from a recipient-issued self-invoice/document where the underlying law requires one.

**Product requirements**
- Model supply category, supplier registration status, recipient liability under reverse charge, import-of-services status, document issuer and statutory document type as distinct fields.
- Use an effective-dated rule configuration, so transactions before 1 January 2027 retain the prior rule version.
- Validate that the correct party/document is being reported. Do not generate or attach an IRN to a document merely because it is an RCM or import transaction.
- Retain the source notification and the decision facts with the compliance result for later audit.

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

## Rules-engine design principles

- Rules must be versioned by effective-from / effective-to dates and a traceable official source.
- Determine applicability from tenant-authorized legal-entity, PAN/GSTIN, turnover-history, supply/document and exemption facts; never use another tenant's facts.
- Keep statutory rules separate from provider/API capabilities. A sandbox feature is not proof that a production endpoint has adopted it.
- Prefer server-side shared policy functions over duplicated UI constants. The UI may preview warnings, but the server must repeat decisive validations before save or submission.
- A changed rule should add boundary tests for the day before and day of its effective date, applicable and excluded taxpayers, each document type, manual and API paths, and old-format records.
- If a required fact is unavailable or ambiguous, ask the user to configure or confirm it; do not guess, fabricate turnover, assume eligibility, or silently issue a compliance result.

## Primary sources

1. CBIC, Notification No. 04/2026-Central Tax, 26 October 2026, effective 1 January 2027: https://egazette.gov.in/WriteReadData/2026/277451.pdf
2. GSTN, Revision in E-Way Bill and Consolidated E-Way Bill Numbering Formats w.e.f. 1 January 2027, 4 November 2026: https://docs.ewaybillgst.gov.in/Documents/ewb_no_14digits_advisory.pdf
3. GSTN E-Way Bill API developer portal, Release Notes (21 November 2026): https://docs.ewaybillgst.gov.in/apidocs/release-notes.html
4. IRP, E-Invoicing Mandate and applicability timeline: https://einvoice6.gst.gov.in/content/einvoice-mandate/
5. IRP, revised 30-day reporting restriction for taxpayers with AATO of ₹10 crore and above: https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
6. GSTN advisory on the 30-day reporting restriction: https://services.gst.gov.in/services/advisoryandreleases/read/543

## Review discipline

Review this register against official Gazette notifications, GSTN portal announcements and API release notes before each statutory release. A newer official amendment supersedes this register. Never let the local assistant present this document as a substitute for current legal review.
