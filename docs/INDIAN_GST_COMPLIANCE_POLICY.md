# Indian GST compliance policy reference

**Reference checked:** 20 December 2026  
**Scope:** E-invoice and e-way bill decision support for BizBook Pro.  
**Use:** Operational knowledge for validation, prompts, and pre-save warnings. This reference does not replace the applicable Act, Rules, notifications, or professional review. Recheck official sources before changing a statutory rule.

## E-invoice applicability

- The Invoice Registration Portal's mandate guidance states that e-invoicing applies to eligible registered persons with aggregate annual turnover of **₹5 crore or more** in any preceding financial year from FY 2017–18 onwards.
- Turnover is assessed across GST registrations under the same PAN; one tenant GSTIN's turnover alone may therefore be insufficient.
- Applicability also depends on the taxpayer's category and statutory exclusions. Do not infer eligibility from turnover alone or assume every GST-registered business must generate an IRN.
- The current BizBook Pro tenant schema stores the GSTIN but does not store PAN-wide historical AATO or a verified applicability decision. The current IRN API requires supplier and buyer GSTINs and constructs a B2B supply payload. SEZ, export, and deemed-export transaction types are not yet modelled end-to-end. Do not silently classify these transactions as ordinary B2B.

## Thirty-day IRP reporting restriction

- Effective **1 April 2025**, taxpayers with AATO of **₹10 crore or more** must report covered e-invoices within **30 days of the document date**.
- The IRP advisory applies this restriction to invoices, credit notes, and debit notes. The portal rejects documents reported beyond the permitted window.
- Apply this restriction only when the tenant's PAN-wide AATO and applicability have been verified. Do not assume the ₹10 crore condition from a single GSTIN or from the invoice amount.
- BizBook Pro currently has no tenant-level AATO field or verified AATO evidence timestamp, so this deadline cannot yet be enforced reliably per tenant. A future implementation should store the verified turnover value, financial year, source, and verification date, and make the reporting window effective-dated and configurable.

## E-way bill decision rules

- Under CGST Rule 138, the general rule requires e-way bill information before movement where the consignment value **exceeds ₹50,000**, for supply, reasons other than supply, and inward supply from an unregistered person.
- The rule permits the registered person or transporter to generate and carry an e-way bill voluntarily when the consignment value is below ₹50,000.
- The rule contains specific exceptions, including specified inter-state principal-to-job-worker movements and specified inter-state handicraft movements, irrespective of value. Do not reduce the decision to a single amount comparison.
- State and Union Territory rules may prescribe different thresholds for intra-state movement. The applicable movement origin, destination, goods category, and current state notification must be considered.
- E-way bill decisions should use statutory consignment value and movement facts, not blindly substitute the invoice grand total. The UI should retain a voluntary generation path where the user is permitted to generate below the general threshold.

## E-Way Bill validity extension request

The GSTN/NIC E-Way Bill API's EXTENDVALIDITY schema requires the current place, current state code, six-digit PIN code, remaining distance, extension reason code, extension remarks and EWB number. The request also carries transport mode, vehicle and (where applicable) transport-document details.

- Extension reason codes are master values; accept only 1 (natural calamity), 2 (law and order), 4 (transshipment), 5 (accident), and 99 (others), subject to the selected provider's current master.
- For transport modes 1–4, NIC specifies `consignmentStatus: "M"` and a blank `transitType`. For mode 5 (in transit), NIC specifies `consignmentStatus: "T"` and a `transitType` of R (road), W (warehouse), or O (others).
- Road movement requires a valid vehicle number. Rail, Air, Ship and Metro Rail require transport-document number and date; a vehicle number is optional for those non-road modes when the selected service permits it. Accept the NIC vehicle-number formats, including temporary, defence and neighbouring-country formats where applicable.
- Serialize transport-document dates as DD/MM/YYYY at the NIC boundary. Keep input validation strict and reject impossible calendar dates.
- Metro Rail extension mode 6 is not assumed to be supported by a provider's production extension API merely because the web portal or sandbox supports the mode. Use manual portal submission until the selected provider confirms production support.
- Do not update the stored original journey distance with the remaining distance entered for an extension. Preserve the extension request in the audit trail.
- NIC permits an extension from 8 hours before until 8 hours after the current validity expiry; validate this bounded window instead of rejecting every post-expiry request.
- Remaining distance must not exceed the original journey distance. Preserve the original journey distance when recording an extension.
- An EWB with status GENERATED or EXTENDED remains active for a later extension or cancellation while its current validity remains in force.

**Official NIC references**
- Extend Validity API request schema and sample: https://docs.ewaybillgst.gov.in/apidocs/version1.03/extend-validity.html
- API release notes for movement/transit status rules: https://docs.ewaybillgst.gov.in/apidocs/release-notes.html

## Required future policy architecture

1. Keep statutory thresholds, effective dates, exemptions, and state-specific overrides in a versioned policy module or data configuration; avoid scattering numeric constants across UI and API routes.
2. Store tenant compliance facts separately from policy: PAN-wide AATO by financial year, verification source/date, taxpayer category, exemption status and reason, GSTIN registrations, and the person responsible for confirmation.
3. Model invoice supply type explicitly, including ordinary B2B, SEZ with/without payment, export with/without payment, and deemed export where supported. Store place of supply and export/SEZ evidence needed for the IRP schema.
4. Apply reporting-window checks to the correct document types and only when the effective-dated policy and verified tenant facts make the restriction applicable.
5. For e-way bills, evaluate consignment value, movement reason, origin/destination state, goods exemptions, job-work/handicraft exceptions, and voluntary generation separately.
6. Show a pre-submit explanation and payload preview. Never submit a legally ambiguous document by silently changing its supply type.
7. Keep IRP/GSP provider selection configurable per tenant. Provider outages must not cause an unapproved external-provider fallback or fabricate an IRN/EBN.

## Official references

- IRP e-invoicing mandate and applicability timeline: https://einvoice6.gst.gov.in/content/einvoice-mandate/
- IRP 30-day reporting restriction advisory: https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
- CBIC e-way bill rules, including Rule 138: https://cbic-gst.gov.in/ewaybill-rules.html
- E-way bill system FAQ: https://docs.ewaybillgst.gov.in/html/faq_new.html


## Current ITC reconciliation and Invoice Management System controls — checked 20 December 2026

GSTR-2B is a static, auto-drafted statement of inward-supply and ITC information. The GST Portal guidance identifies supplier-filed GSTR-1/1A/IFF, GSTR-5, ISD GSTR-6 and import-of-goods data received through ICEGATE as sources. It is a reconciliation input, not a final legal determination that every listed amount is eligible.

- Reconcile the purchase register against GSTR-2B at document level using supplier GSTIN, document type/number/date, taxable value, tax heads, amendments and credit/debit notes. Detect duplicate claims and preserve a traceable match status and source period.
- Respect IMS states: accepted, rejected and pending. Rejected records must not be treated as available ITC; pending records remain unresolved and are not included in that period's GSTR-2B; records accepted or left with no action flow according to current portal rules. Recompute/review the relevant GSTR-2B after post-generation IMS actions and before GSTR-3B filing.
- Credit-note handling must preserve the actual ITC previously availed. Where the current IMS workflow permits a partial reversal, calculate the reversal from the amount actually availed, not automatically from the full credit-note tax amount. Do not assume the same workflow applies to every document type or period.
- GSTR-2B's "ITC available" classification is not sufficient by itself. Apply the conditions in CGST Act sections 16 and 17, Rule 36(4), blocked-credit rules, business-use/apportionment rules, receipt of supply, valid tax documents, tax-payment conditions, and applicable time limits. The portal itself cautions that other ineligibility scenarios may exist outside its displayed "ITC not available" cases.
- Section 16(4) generally sets the cut-off at 30 November following the end of the relevant financial year or furnishing of the annual return, whichever is earlier. Preserve the applicable statutory exceptions in sections 16(5) and 16(6); do not hard-code a single date without checking document year and exception facts.
- Under the second proviso to section 16(2) and Rule 37, where applicable to a non-RCM supply, failure to pay the supplier the value plus tax within 180 days requires proportionate reversal/payment with applicable interest. Re-availment is tied to subsequent payment. Do not apply this 180-day supplier-payment condition to reverse-charge supplies.
- Separate import-of-goods credit supported by bill of entry/ICEGATE data, ISD distributions, domestic supplier invoices and import-of-services RCM. Import-of-services RCM credit is not simply a domestic supplier invoice in GSTR-2B; require evidence of tax payment and normal eligibility checks.
- Never auto-claim, post or file ITC solely because an invoice appears in GSTR-2B or is accepted in IMS. Present matched, missing, mismatched, pending, rejected, duplicate, blocked and review-required states distinctly, with a human review before filing.

**Official portal references**
- GST Portal, Form GSTR-2B FAQs and data sources: https://tutorial.gst.gov.in/userguide/returns/FAQ_gstr2b.htm
- GST Portal, IMS Dashboard manual and accepted/rejected/pending states: https://tutorial.gst.gov.in/userguide/returns/Manual_IMS_Dashboard.htm
- GSTN, IMS credit-note partial reversal advisory: https://cgstcustvmzone.gov.in/returns-advisory-new-changes-in-invoice-management-system-ims/
- GSTN, 22 October 2025 clarification that GSTR-2B generation and ITC auto-population remain unchanged: https://cgstcustvmzone.gov.in/returns-attention-important-advisory-on-ims/
- CBIC, Input Tax Credit Rules including Rule 37: https://cbic-gst.gov.in/input-tax-credit-rules.html
- GST Council, Circular No. 237/31/2024-GST (sections 16(5) and 16(6)): https://gstcouncil.gov.in/node/5219

## E-Way Bill operational limits and paused enhancements — checked 20 December 2026

- The standard validity for regular transport is one day for every 200 km or part thereof; for over-dimensional cargo it is one day for every 20 km or part thereof. Apply the relevant rule and any notified special category rather than assuming one distance rule for every movement.
- The NIC E-Way Bill API advisory specifies a 180-day maximum age for the document date when generating an EWB and a 360-day outer limit from EWB generation for extension. These are separate controls: validate the source document age at generation and the EWB age at extension.
- Two-factor authentication is mandatory for taxpayers and transporters from 1 April 2025, per the E-Way Bill portal advisory. Treat authentication as a portal-access requirement, not as a substitute for business authorization.
- GSTN's 29 July 2026 advisory states that the proposed E-Way Bill enhancements previously announced for 1 August 2026 were put on hold until further notice. Do not implement those paused enhancements in production unless a later official advisory reactivates them.
- Continue to apply the general ₹50,000 threshold with statutory exceptions and state-specific intra-state rules; do not make a blanket assumption that every movement below the threshold is exempt.

**Official NIC references**
- E-Way Bill FAQ (threshold, validity and distance rules): https://docs.ewaybillgst.gov.in/html/faq1.html
- NIC API validations (180-day document-age and 360-day extension cap): https://docs.ewaybillgst.gov.in/apidocs/downloads/Additional_Validations_20241217.pdf
- GSTN advisory placing proposed EWB enhancements on hold, 29 July 2026: https://docs.ewaybillgst.gov.in/Documents/eWaybill_hold_Advisory.pdf
- E-Way Bill portal updates, including 2FA effective 1 April 2025: https://docs.ewaybillgst.gov.in/ewb.html
