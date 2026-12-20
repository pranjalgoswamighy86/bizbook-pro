// Pure GST compliance decisions. No database or network access.
//
// Thresholds below are configuration of record for this product and must be
// re-confirmed against the current CBIC / GSTN notification before a legal
// change is made. They are exported as named constants so a change is a
// one-line, test-covered edit.

import { STATE_CODES, getStateCode } from './gst-utils'

/** E-invoicing applies when PAN-level AATO in any FY since 2017-18 is at or above this. */
export const EINVOICE_AATO_THRESHOLD_INR = 5_00_00_000
/** Taxpayers at or above this AATO must report an invoice to the IRP within 30 days. */
export const EINVOICE_30_DAY_AATO_INR = 10_00_00_000
export const EINVOICE_REPORTING_WINDOW_DAYS = 30
/** An e-way bill is mandatory when the consignment value exceeds this. */
export const EWB_MANDATORY_ABOVE_INR = 50_000

const DAY_MS = 24 * 60 * 60 * 1000

export function isValidStateCode(code: unknown): code is string {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(STATE_CODES, code)
}

/** Accepts "27", or "27-Maharashtra"; returns the 2-digit code or null. */
export function normalizePlaceOfSupply(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value.trim().match(/^(\d{2})(?:\s*[-:]\s*(.+))?$/)
  const code = match?.[1] || ''
  if (!match || !isValidStateCode(code)) return null
  const suppliedLabel = match[2]?.trim()
  if (suppliedLabel) {
    const normalizeLabel = (label: string) => label.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (normalizeLabel(suppliedLabel) !== normalizeLabel(STATE_CODES[code])) return null
  }
  return code
}

export type SupplyJurisdiction = {
  interState: boolean | null
  supplierStateCode: string
  placeOfSupplyCode: string
  source: 'PERSISTED_PLACE_OF_SUPPLY' | 'LEGACY_BUYER_GSTIN' | 'UNDETERMINED'
}

/**
 * Intra/inter-state is decided by supplier location versus the persisted Place
 * of Supply. Buyer GSTIN state is only a fallback for historic invoices that
 * pre-date the persisted field; historic records are never rewritten.
 */
export function resolveSupplyJurisdiction(input: {
  supplierGstin?: string | null
  placeOfSupply?: string | null
  buyerGstin?: string | null
}): SupplyJurisdiction {
  const supplierStateCode = getStateCode(input.supplierGstin || '')
  const persisted = normalizePlaceOfSupply(input.placeOfSupply)
  if (persisted && supplierStateCode) {
    return { interState: persisted !== supplierStateCode, supplierStateCode, placeOfSupplyCode: persisted, source: 'PERSISTED_PLACE_OF_SUPPLY' }
  }
  const buyerState = getStateCode(input.buyerGstin || '')
  if (supplierStateCode && buyerState) {
    return { interState: buyerState !== supplierStateCode, supplierStateCode, placeOfSupplyCode: buyerState, source: 'LEGACY_BUYER_GSTIN' }
  }
  return { interState: null, supplierStateCode, placeOfSupplyCode: persisted || buyerState, source: 'UNDETERMINED' }
}

/** Boolean for tax split; undetermined keeps the provisional intra-state split. */
export function isInterStateForSale(input: Parameters<typeof resolveSupplyJurisdiction>[0]): boolean {
  return resolveSupplyJurisdiction(input).interState === true
}

export function panFromGstin(gstin: string | null | undefined): string | null {
  const g = String(gstin || '').trim().toUpperCase()
  return g.length === 15 ? g.slice(2, 12) : null
}

export type AatoDeclaration = { pan: string; aato: number }

/** Sum declared AATO of every registration under one PAN (not per GSTIN). */
export function aggregateAatoByPan(pan: string, declarations: AatoDeclaration[]): number {
  return declarations
    .filter((d) => d.pan === pan && Number.isFinite(d.aato) && d.aato > 0)
    .reduce((sum, d) => sum + d.aato, 0)
}

export type EinvoiceDecision = {
  applicable: boolean | null
  reportingWindowDays: number | null
  reason: string
}

/** AATO is the PAN-level figure; null/NaN means the fact is not recorded. */
export function einvoiceObligation(panAato: number | null | undefined): EinvoiceDecision {
  if (panAato === null || panAato === undefined || !Number.isFinite(panAato) || panAato < 0) {
    return { applicable: null, reportingWindowDays: null, reason: 'AATO not recorded; applicability cannot be determined' }
  }
  if (panAato < EINVOICE_AATO_THRESHOLD_INR) {
    return { applicable: false, reportingWindowDays: null, reason: 'PAN AATO is below the e-invoice threshold' }
  }
  const window = panAato >= EINVOICE_30_DAY_AATO_INR ? EINVOICE_REPORTING_WINDOW_DAYS : null
  return { applicable: true, reportingWindowDays: window, reason: window ? 'E-invoice applicable; 30-day IRP reporting window applies' : 'E-invoice applicable; no separate 30-day window recorded for this AATO band' }
}

/** Whole days from invoice date to now; the 30-day window is inclusive of day 30. */
export function isWithinReportingWindow(invoiceDate: Date, now: Date, windowDays: number | null): boolean {
  const invoiceTime = invoiceDate instanceof Date ? invoiceDate.getTime() : Number.NaN
  const nowTime = now instanceof Date ? now.getTime() : Number.NaN
  if (!Number.isFinite(invoiceTime) || !Number.isFinite(nowTime)) return false
  const elapsedDays = (nowTime - invoiceTime) / DAY_MS
  if (elapsedDays < 0) return false
  if (windowDays === null) return true
  if (!Number.isFinite(windowDays) || windowDays < 0) return false
  return elapsedDays <= windowDays
}

export type EwbDecision = { mandatory: boolean; allowed: boolean; voluntary: boolean; reason: string }

/** Below the threshold generation is allowed voluntarily; it is never blocked. */
export function ewayBillRequirement(consignmentValue: number): EwbDecision {
  if (!Number.isFinite(consignmentValue) || consignmentValue < 0) {
    return { mandatory: false, allowed: false, voluntary: false, reason: 'Invalid consignment value' }
  }
  if (consignmentValue > EWB_MANDATORY_ABOVE_INR) {
    return { mandatory: true, allowed: true, voluntary: false, reason: 'Consignment value exceeds the mandatory threshold' }
  }
  return { mandatory: false, allowed: true, voluntary: true, reason: 'Below the mandatory threshold; voluntary generation allowed' }
}

export type ShipToInput = { name?: string | null; address?: string | null; pin?: string | number | null; stateCode?: string | null }

/** Ship-To is optional; when any field is given it must be complete and valid. */
export function validateOptionalShipTo(shipTo: ShipToInput | null | undefined): { valid: boolean; provided: boolean; error?: string } {
  const fields = [shipTo?.name, shipTo?.address, shipTo?.pin, shipTo?.stateCode]
  const provided = fields.some((f) => f !== undefined && f !== null && String(f).trim() !== '')
  if (!provided) return { valid: true, provided: false }
  if (!String(shipTo?.name || '').trim() || !String(shipTo?.address || '').trim()) {
    return { valid: false, provided, error: 'Ship-To needs both a name and an address' }
  }
  if (!/^[1-9]\d{5}$/.test(String(shipTo?.pin ?? '').trim())) return { valid: false, provided, error: 'Ship-To needs a valid six-digit PIN' }
  if (!isValidStateCode(shipTo?.stateCode)) return { valid: false, provided, error: 'Ship-To needs a valid state code' }
  return { valid: true, provided }
}

/** HSN for goods (min digits depend on recorded AATO); SAC for services (6 digits, 99 prefix). */
export function validateHsnSac(code: string, opts: { isService: boolean; panAato?: number | null }): { valid: boolean; error?: string } {
  const c = String(code || '').trim()
  if (!c) return { valid: false, error: 'HSN/SAC code is required' }
  if (opts.isService) {
    return /^99\d{4}$/.test(c) ? { valid: true } : { valid: false, error: `SAC "${c}" must be 6 digits starting with 99` }
  }
  if (!/^(\d{4}|\d{6}|\d{8})$/.test(c)) return { valid: false, error: `HSN "${c}" must be 4, 6 or 8 digits` }
  const aato = opts.panAato
  if (typeof aato === 'number' && Number.isFinite(aato) && aato > EINVOICE_AATO_THRESHOLD_INR && c.length < 6) {
    return { valid: false, error: `HSN "${c}" must be at least 6 digits when PAN AATO exceeds the 5 crore threshold` }
  }
  return { valid: true }
}
