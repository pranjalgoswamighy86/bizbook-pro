# Indian GST compliance policy reference

**Reference checked:** 16 December 2026  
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
