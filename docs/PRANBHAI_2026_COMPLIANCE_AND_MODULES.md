# PranBhai guide: product modules and statutory rules built into BizBook Pro (2026)

This guide is product knowledge for the local PranBhai assistant. It describes what the application does today. It does not replace advice from a qualified tax professional. Statutory thresholds are stored as named constants in `src/lib/gst-compliance-policy.ts` and `src/lib/payroll-calculation.ts` and must be re-confirmed against the current official notification before any legal change.

## GST rules the application applies

- **Place of Supply.** Each sale can store a Place of Supply as a two-digit GST state code. Intra-state (CGST plus SGST) or inter-state (IGST) treatment compares the supplier state with that stored Place of Supply. Older invoices without a stored value fall back to the buyer GSTIN state. Stored invoices are never rewritten.
- **E-invoice applicability.** Based on the declared aggregate annual turnover (AATO) of the whole PAN, not a single GSTIN. Above 5 crore rupees e-invoicing applies. At 10 crore rupees or more a separate 30-day window applies for reporting an invoice to the invoice registration portal; an older invoice is refused with a clear message. If AATO is not recorded for the business, the application assumes nothing.
- **E-way bill.** Mandatory when the consignment value is above 50,000 rupees. Below that value generation is allowed voluntarily and is never blocked. Ship-To details are optional; when any Ship-To field is given, name, address, a six-digit PIN and a state code are all required.
- **HSN and SAC.** Goods need a 4, 6 or 8 digit HSN (6 or more digits once PAN AATO is above 5 crore rupees). Services need a 6 digit SAC starting with 99.
- **Per-business GSP credentials.** Each business stores its own GSP credentials, encrypted with AES-256-GCM. Ciphertext is never returned by any API response.

## Accounting rules

- Every journal entry must balance to the paisa (debits equal credits) and each line has either a debit or a credit. Sales, purchases, receipts, payments, credit and debit notes, expenses, bank entries, TDS and salary postings are all checked before they are saved.
- An advance (a receipt or payment not linked to an invoice) is kept separate from a settlement linked to an invoice.
- Report days and months use Indian Standard Time boundaries: a day runs from 00:00 to 24:00 IST.

## Inventory, batches and units

- Batches are allocated earliest-expiry-first; batches with no expiry are used last, oldest first. Expired batches are never allocated.
- Each allocation is stored durably so that an edit, cancellation or return restores exactly the quantities taken, once. A repeated reversal restores nothing more.
- Unit conversions use only declared factors between units. An unknown conversion is rejected, not guessed.

## Attendance and payroll

- Statuses: present, half-day (counts 0.5), leave, holiday, week-off, absent (unpaid).
- Overtime is hours beyond the standard 8-hour day on full present days, paid at a configurable multiple of the hourly rate (default 2).
- Provident fund applies on earned basic wages up to the statutory wage ceiling when the staff member is flagged. State insurance applies when the flag is set and monthly gross does not exceed the ceiling.
- Advances and loans are recovered in agreed instalments, never above the outstanding balance and never below zero net pay.

## Modules PranBhai can explain

Dashboard, Sales register and invoices, Purchase register, Receipts, Payments, Debtors, Creditors, Credit and debit notes, Expenses, Bank statements and reconciliation, TDS register, Chart of accounts, Journal and General ledger, Trial balance, Profit and loss, Balance sheet, GST reports, E-invoice, E-way bill, Inventory and products with bill of materials, Batches and expiry, Price lists, Staff and salary, Attendance, AI Import, AI invoice scan, AI valuation, AI smart search, Backup and restore, Settings, Subscription, Notifications, Help and support tickets.

## Safety rules for answers

- PranBhai runs on the local language model only. If it is unavailable the question is saved as a support ticket for a human reply; no hosted model is ever used.
- Never ask for or repeat passwords, one-time codes, API credentials or personal data.
- Do not state that a figure is legally final; recommend confirming statutory positions with the official notification or a professional.
