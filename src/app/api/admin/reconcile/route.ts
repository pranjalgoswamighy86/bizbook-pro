import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'
import { roundTo2 } from '@/lib/gst-utils'
import { auditOpeningBalanceJournals, syncOpeningBalanceJournal } from '@/lib/opening-balance-accounting'

// =====================================================================
// v6.28.3: Comprehensive Database Reconciliation & Remediation API
// =====================================================================
// This endpoint performs a full-database diagnostic sweep across all
// financial tables to identify stored calculation discrepancies, then
// optionally remediates them with transaction-safe updates.
//
// Actions:
//   audit     — Run read-only reconciliation, return all discrepancies
//   remediate — Fix all identified discrepancies (transaction-safe)
//
// All monetary comparisons use a ₹0.01 tolerance to handle historical
// floating-point rounding differences. Remediation rounds to 2 decimals
// using the same roundTo2() helper used everywhere else in the app.
// =====================================================================

const TOLERANCE = 0.01 // ₹0.01 tolerance for floating-point comparisons

interface Discrepancy {
  table: string
  id: string
  field: string
  storedValue: number
  computedValue: number
  difference: number
  description: string
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // Only MAIN_ADMIN can run reconciliation
    const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
    if (access instanceof NextResponse) return access

    if (action === 'audit') {
      return await runAudit(access.tenantId, access.userId, access.user.name)
    }

    if (action === 'remediate') {
      return await runRemediation(access.tenantId, access.userId, access.user.name, body.dryRun !== false)
    }

    // v6.28.11: Repair sale JEs that have incorrect Sales Revenue / AR amounts
    // due to the v6.28.2-v6.28.6 GST back-calculation bug. This action:
    //   1. Finds all SALE-type JEs for the tenant
    //   2. Looks up the corresponding Sale record
    //   3. Recalculates the correct JE lines based on current logic:
    //      - gstAmount=0: Cr Sales = totalAmount (no GST line)
    //      - gstAmount>0: Cr Sales = subtotal, Cr GST = gstAmount
    //   4. Updates the JournalEntryLines directly in a transaction
    if (action === 'repair-sale-jes') {
      return await runRepairSaleJEs(access.tenantId, access.userId, access.user.name)
    }

    return NextResponse.json({ error: 'Invalid action. Use "audit", "remediate", or "repair-sale-jes".' }, { status: 400 })
  } catch (error: any) {
    console.error('[RECONCILE] Error:', error)
    return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 })
  }
}

// =====================================================================
// AUDIT — read-only sweep of all financial tables
// =====================================================================
async function runAudit(tenantId: string, userId: string, userName: string) {
  const discrepancies: Discrepancy[] = []
  const stats: Record<string, { total: number; checked: number; flagged: number }> = {}

  // ---- 1. SALES: totalAmount vs subtotal - discount + gstAmount ----
  const sales = await db.sale.findMany({
    where: { tenantId, isDeleted: false },
    select: {
      id: true, invoiceNumber: true, subtotal: true, gstAmount: true,
      totalAmount: true, discountPercent: true, amountReceived: true, amountPaid: true,
      paymentStatus: true,
    },
  })
  stats.sales = { total: sales.length, checked: sales.length, flagged: 0 }
  for (const s of sales) {
    // Check 1a: totalAmount should = (subtotal - discountAmount) + gstAmount
    const discountAmount = roundTo2((s.subtotal || 0) * (s.discountPercent || 0) / 100)
    const expectedTotal = roundTo2((s.subtotal || 0) - discountAmount + (s.gstAmount || 0))
    if (Math.abs((s.totalAmount || 0) - expectedTotal) > TOLERANCE) {
      discrepancies.push({
        table: 'Sale', id: s.id, field: 'totalAmount',
        storedValue: s.totalAmount || 0, computedValue: expectedTotal,
        difference: roundTo2((s.totalAmount || 0) - expectedTotal),
        description: `Sale ${s.invoiceNumber}: totalAmount=${s.totalAmount} but should be subtotal(${s.subtotal}) - discount(${discountAmount}) + gst(${s.gstAmount}) = ${expectedTotal}`,
      })
      stats.sales.flagged++
    }

    // Check 1b: amountPaid should match amountReceived (backward-compat field)
    if (Math.abs((s.amountReceived || 0) - (s.amountPaid || 0)) > TOLERANCE) {
      discrepancies.push({
        table: 'Sale', id: s.id, field: 'amountPaid',
        storedValue: s.amountPaid || 0, computedValue: s.amountReceived || 0,
        difference: roundTo2((s.amountPaid || 0) - (s.amountReceived || 0)),
        description: `Sale ${s.invoiceNumber}: amountPaid=${s.amountPaid} but amountReceived=${s.amountReceived} — these should match`,
      })
      stats.sales.flagged++
    }

    // Check 1c: paymentStatus consistency
    const received = s.amountReceived || s.amountPaid || 0
    const total = s.totalAmount || 0
    let expectedStatus = 'PENDING'
    if (received >= total && total > 0) expectedStatus = 'RECEIVED'
    else if (received > 0) expectedStatus = 'PARTIAL'
    const normalizedStatus = (s.paymentStatus === 'PAID' ? 'RECEIVED' : s.paymentStatus === 'UNPAID' ? 'PENDING' : s.paymentStatus)
    if (normalizedStatus !== expectedStatus) {
      discrepancies.push({
        table: 'Sale', id: s.id, field: 'paymentStatus',
        storedValue: 0, computedValue: 0, difference: 0,
        description: `Sale ${s.invoiceNumber}: paymentStatus="${s.paymentStatus}" but should be "${expectedStatus}" (received=${received}, total=${total})`,
      })
      stats.sales.flagged++
    }
  }

  // ---- 2. PURCHASES: totalAmount vs subtotal + gstAmount ----
  const purchases = await db.purchase.findMany({
    where: { tenantId, isDeleted: false },
    select: {
      id: true, invoiceNumber: true, subtotal: true, gstAmount: true,
      totalAmount: true, amountPaid: true, paymentStatus: true,
    },
  })
  stats.purchases = { total: purchases.length, checked: purchases.length, flagged: 0 }
  for (const p of purchases) {
    const expectedTotal = roundTo2((p.subtotal || 0) + (p.gstAmount || 0))
    if (Math.abs((p.totalAmount || 0) - expectedTotal) > TOLERANCE) {
      discrepancies.push({
        table: 'Purchase', id: p.id, field: 'totalAmount',
        storedValue: p.totalAmount || 0, computedValue: expectedTotal,
        difference: roundTo2((p.totalAmount || 0) - expectedTotal),
        description: `Purchase ${p.invoiceNumber}: totalAmount=${p.totalAmount} but should be subtotal(${p.subtotal}) + gst(${p.gstAmount}) = ${expectedTotal}`,
      })
      stats.purchases.flagged++
    }

    // Check paymentStatus consistency
    const paid = p.amountPaid || 0
    const total = p.totalAmount || 0
    let expectedStatus = 'UNPAID'
    if (paid >= total && total > 0) expectedStatus = 'PAID'
    else if (paid > 0) expectedStatus = 'PARTIAL'
    if (p.paymentStatus !== expectedStatus) {
      discrepancies.push({
        table: 'Purchase', id: p.id, field: 'paymentStatus',
        storedValue: 0, computedValue: 0, difference: 0,
        description: `Purchase ${p.invoiceNumber}: paymentStatus="${p.paymentStatus}" but should be "${expectedStatus}" (paid=${paid}, total=${total})`,
      })
      stats.purchases.flagged++
    }
  }

  // ---- 3. RECEIVABLES: Debtor.currentBalance vs sum of outstanding sale dues ----
  const debtors = await db.debtor.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, name: true, openingBalance: true, currentBalance: true },
  })
  const outstandingSales = await db.sale.findMany({
    where: { tenantId, isDeleted: false, paymentStatus: { not: 'RECEIVED' } },
    select: { partyName: true, totalAmount: true, amountReceived: true, amountPaid: true },
  })
  const receivableByParty: Record<string, number> = {}
  for (const s of outstandingSales) {
    const due = (s.totalAmount || 0) - (s.amountReceived || s.amountPaid || 0)
    if (due > 0) receivableByParty[s.partyName] = (receivableByParty[s.partyName] || 0) + due
  }
  stats.debtors = { total: debtors.length, checked: debtors.length, flagged: 0 }
  for (const d of debtors) {
    const expectedBalance = roundTo2((receivableByParty[d.name] || 0) + (d.openingBalance || 0))
    if (Math.abs((d.currentBalance || 0) - expectedBalance) > TOLERANCE) {
      discrepancies.push({
        table: 'Debtor', id: d.id, field: 'currentBalance',
        storedValue: d.currentBalance || 0, computedValue: expectedBalance,
        difference: roundTo2((d.currentBalance || 0) - expectedBalance),
        description: `Debtor "${d.name}": currentBalance=${d.currentBalance} but should be outstanding_sales(${receivableByParty[d.name] || 0}) + opening(${d.openingBalance || 0}) = ${expectedBalance}`,
      })
      stats.debtors.flagged++
    }
  }

  // ---- 4. PAYABLES: Creditor.currentBalance vs sum of outstanding purchase dues ----
  const creditors = await db.creditor.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, name: true, openingBalance: true, currentBalance: true },
  })
  const outstandingPurchases = await db.purchase.findMany({
    where: { tenantId, isDeleted: false, paymentStatus: { not: 'PAID' } },
    select: { partyName: true, totalAmount: true, amountPaid: true },
  })
  const payableByParty: Record<string, number> = {}
  for (const p of outstandingPurchases) {
    const due = (p.totalAmount || 0) - (p.amountPaid || 0)
    if (due > 0) payableByParty[p.partyName] = (payableByParty[p.partyName] || 0) + due
  }
  stats.creditors = { total: creditors.length, checked: creditors.length, flagged: 0 }
  for (const c of creditors) {
    const expectedBalance = roundTo2((payableByParty[c.name] || 0) + (c.openingBalance || 0))
    if (Math.abs((c.currentBalance || 0) - expectedBalance) > TOLERANCE) {
      discrepancies.push({
        table: 'Creditor', id: c.id, field: 'currentBalance',
        storedValue: c.currentBalance || 0, computedValue: expectedBalance,
        difference: roundTo2((c.currentBalance || 0) - expectedBalance),
        description: `Creditor "${c.name}": currentBalance=${c.currentBalance} but should be outstanding_purchases(${payableByParty[c.name] || 0}) + opening(${c.openingBalance || 0}) = ${expectedBalance}`,
      })
      stats.creditors.flagged++
    }
  }

  const openingBalanceJournals = await auditOpeningBalanceJournals(db, tenantId)
  stats.openingBalances = {
    total: debtors.length + creditors.length,
    checked: debtors.length + creditors.length,
    flagged: openingBalanceJournals.length,
  }
  discrepancies.push(...openingBalanceJournals)

  // ---- 5. GL INTEGRITY: JournalEntry total debits == total credits ----
  const journalEntries = await db.journalEntry.findMany({
    where: { tenantId, isPosted: true },
    include: { lines: { select: { debit: true, credit: true } } },
  })
  stats.journalEntries = { total: journalEntries.length, checked: journalEntries.length, flagged: 0 }
  for (const je of journalEntries) {
    const totalDebits = roundTo2(je.lines.reduce((s, l) => s + (l.debit || 0), 0))
    const totalCredits = roundTo2(je.lines.reduce((s, l) => s + (l.credit || 0), 0))
    if (Math.abs(totalDebits - totalCredits) > TOLERANCE) {
      discrepancies.push({
        table: 'JournalEntry', id: je.id, field: 'balance',
        storedValue: totalDebits, computedValue: totalCredits,
        difference: roundTo2(totalDebits - totalCredits),
        description: `JE ${je.reference || je.id.slice(0, 8)}: debits=${totalDebits} ≠ credits=${totalCredits} (diff=${roundTo2(totalDebits - totalCredits)})`,
      })
      stats.journalEntries.flagged++
    }
  }

  // ---- 6. INVENTORY: value should = currentStock × purchasePrice ----
  const inventory = await db.inventoryItem.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, name: true, currentStock: true, purchasePrice: true, value: true },
  })
  stats.inventory = { total: inventory.length, checked: inventory.length, flagged: 0 }
  for (const item of inventory) {
    const expectedValue = roundTo2((item.currentStock || 0) * (item.purchasePrice || 0))
    if (Math.abs((item.value || 0) - expectedValue) > TOLERANCE) {
      discrepancies.push({
        table: 'InventoryItem', id: item.id, field: 'value',
        storedValue: item.value || 0, computedValue: expectedValue,
        difference: roundTo2((item.value || 0) - expectedValue),
        description: `Item "${item.name}": value=${item.value} but should be stock(${item.currentStock}) × price(${item.purchasePrice}) = ${expectedValue}`,
      })
      stats.inventory.flagged++
    }
  }

  // ---- 7. ORPHANED JEs: sourceType=SALE/PURCHASE/EXPENSE but source record is soft-deleted ----
  const saleJEs = await db.journalEntry.findMany({
    where: { tenantId, sourceType: 'SALE', isPosted: true },
    select: { id: true, reference: true, sourceId: true },
  })
  stats.orphanedJEs = { total: saleJEs.length, checked: saleJEs.length, flagged: 0 }
  for (const je of saleJEs) {
    if (!je.sourceId) continue
    const sale = await db.sale.findFirst({ where: { id: je.sourceId, tenantId }, select: { isDeleted: true, invoiceNumber: true } })
    if (sale?.isDeleted) {
      // Check if a reversal JE exists
      const reversal = await db.journalEntry.findFirst({
        where: { tenantId, sourceType: 'MANUAL', reference: { startsWith: `REVERSAL-${je.reference}` } },
      })
      if (!reversal) {
        discrepancies.push({
          table: 'JournalEntry', id: je.id, field: 'orphaned',
          storedValue: 0, computedValue: 0, difference: 0,
          description: `JE ${je.reference} references Sale ${sale.invoiceNumber} which is soft-deleted but no reversal JE exists`,
        })
        stats.orphanedJEs.flagged++
      }
    }
  }

  // ---- Summary ----
  const summary = {
    totalDiscrepancies: discrepancies.length,
    tablesAudited: Object.keys(stats).length,
    stats,
    generatedAt: new Date().toISOString(),
  }

  await writeAuditLog({
    tenantId, userId, userName,
    action: 'CREATE',
    entityType: 'Reconciliation',
    entityId: 'audit',
    entityName: `Database audit: ${discrepancies.length} discrepancies found`,
    changes: { summary },
  }).catch(() => {})

  return NextResponse.json({ success: true, summary, discrepancies })
}

// =====================================================================
// REMEDIATE — transaction-safe fix of all identified discrepancies
// =====================================================================
async function runRemediation(tenantId: string, userId: string, userName: string, dryRun: boolean) {
  // First run the audit to get the list of discrepancies
  const auditResult = await runAuditInternal(tenantId)
  const { discrepancies } = auditResult

  if (discrepancies.length === 0) {
    return NextResponse.json({
      success: true,
      message: 'No discrepancies found. Database is already in sync.',
      fixed: 0,
    })
  }

  if (dryRun) {
    return NextResponse.json({
      success: true,
      message: `DRY RUN: ${discrepancies.length} discrepancies would be fixed. Set dryRun=false to apply.`,
      wouldFix: discrepancies.length,
      discrepancies: discrepancies.slice(0, 20), // preview first 20
    })
  }

  // Group discrepancies by table for batch remediation
  const byTable: Record<string, Discrepancy[]> = {}
  for (const d of discrepancies) {
    if (!byTable[d.table]) byTable[d.table] = []
    byTable[d.table].push(d)
  }

  let fixed = 0
  const fixes: string[] = []

  // Fix Sales: recalculate totalAmount, amountPaid, paymentStatus
  if (byTable.Sale) {
    for (const d of byTable.Sale) {
      await db.$transaction(async (tx) => {
        const sale = await tx.sale.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })
        if (!sale) return
        const discountAmount = roundTo2((sale.subtotal || 0) * (sale.discountPercent || 0) / 100)
        const correctTotal = roundTo2((sale.subtotal || 0) - discountAmount + (sale.gstAmount || 0))
        const correctAmountPaid = sale.amountReceived || sale.amountPaid || 0
        const correctStatus = correctAmountPaid >= correctTotal && correctTotal > 0 ? 'RECEIVED' : correctAmountPaid > 0 ? 'PARTIAL' : 'PENDING'
        await tx.sale.update({
          where: { id: d.id, tenantId, isDeleted: false },
          data: {
            totalAmount: correctTotal,
            amountPaid: correctAmountPaid,
            amountReceived: correctAmountPaid,
            paymentStatus: correctStatus,
          },
        })
        fixed++
        fixes.push(`Sale ${sale.invoiceNumber}: totalAmount=${correctTotal}, status=${correctStatus}`)
      })
    }
  }

  // Fix Purchases: recalculate totalAmount, paymentStatus
  if (byTable.Purchase) {
    for (const d of byTable.Purchase) {
      await db.$transaction(async (tx) => {
        const purchase = await tx.purchase.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })
        if (!purchase) return
        const correctTotal = roundTo2((purchase.subtotal || 0) + (purchase.gstAmount || 0))
        const paid = purchase.amountPaid || 0
        const correctStatus = paid >= correctTotal && correctTotal > 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID'
        await tx.purchase.update({
          where: { id: d.id, tenantId, isDeleted: false },
          data: { totalAmount: correctTotal, paymentStatus: correctStatus },
        })
        fixed++
        fixes.push(`Purchase ${purchase.invoiceNumber}: totalAmount=${correctTotal}, status=${correctStatus}`)
      })
    }
  }

  // Fix Debtors: recalculate currentBalance from outstanding sales
  if (byTable.Debtor) {
    for (const d of byTable.Debtor) {
      await db.$transaction(async (tx) => {
        const debtor = await tx.debtor.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })
        if (!debtor) return
        const outstandingSales = await tx.sale.findMany({
          where: { tenantId, partyName: debtor.name, isDeleted: false, paymentStatus: { not: 'RECEIVED' } },
          select: { totalAmount: true, amountReceived: true, amountPaid: true },
        })
        const saleDerived = outstandingSales.reduce((sum, s) => {
          const due = (s.totalAmount || 0) - (s.amountReceived || s.amountPaid || 0)
          return sum + (due > 0 ? due : 0)
        }, 0)
        const correctBalance = roundTo2(saleDerived + (debtor.openingBalance || 0))
        await tx.debtor.update({ where: { id: d.id, tenantId, isDeleted: false }, data: { currentBalance: correctBalance } })
        fixed++
        fixes.push(`Debtor "${debtor.name}": currentBalance=${correctBalance}`)
      })
    }
  }

  // Fix Creditors: recalculate currentBalance from outstanding purchases
  if (byTable.Creditor) {
    for (const d of byTable.Creditor) {
      await db.$transaction(async (tx) => {
        const creditor = await tx.creditor.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })
        if (!creditor) return
        const outstandingPurchases = await tx.purchase.findMany({
          where: { tenantId, partyName: creditor.name, isDeleted: false, paymentStatus: { not: 'PAID' } },
          select: { totalAmount: true, amountPaid: true },
        })
        const purchaseDerived = outstandingPurchases.reduce((sum, p) => {
          const due = (p.totalAmount || 0) - (p.amountPaid || 0)
          return sum + (due > 0 ? due : 0)
        }, 0)
        const correctBalance = roundTo2(purchaseDerived + (creditor.openingBalance || 0))
        await tx.creditor.update({ where: { id: d.id, tenantId, isDeleted: false }, data: { currentBalance: correctBalance } })
        fixed++
        fixes.push(`Creditor "${creditor.name}": currentBalance=${correctBalance}`)
      })
    }
  }

  // Opening balances must also be present in the general ledger control account.
  // This repair is idempotent: it posts only the difference still missing from
  // the immutable opening-balance journal history.
  if (byTable.OpeningBalance) {
    for (const d of byTable.OpeningBalance) {
      const kind = d.field === 'DEBTOR' ? 'DEBTOR' : d.field === 'CREDITOR' ? 'CREDITOR' : null
      if (!kind) continue
      const model = kind === 'DEBTOR' ? 'debtor' : 'creditor'
      const result = await db.$transaction(async (tx: any) => {
        const ledger = await tx[model].findFirst({
          where: { id: d.id, tenantId, isDeleted: false },
          select: { id: true, name: true, openingBalance: true },
        })
        if (!ledger) return null
        return syncOpeningBalanceJournal(tx, tenantId, userId, kind, ledger.id, ledger.name, ledger.openingBalance)
      }, { isolationLevel: 'Serializable' })
      if (result?.changed) {
        fixed++
        fixes.push(`${kind === 'DEBTOR' ? 'Debtor' : 'Creditor'} "${d.description.split('"')[1] || d.id}": opening balance GL adjusted by ${result.delta}`)
      }
    }
  }

  // Fix Inventory: recalculate value
  if (byTable.InventoryItem) {
    for (const d of byTable.InventoryItem) {
      await db.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({ where: { id: d.id, tenantId, isDeleted: false } })
        if (!item) return
        const correctValue = roundTo2((item.currentStock || 0) * (item.purchasePrice || 0))
        await tx.inventoryItem.update({ where: { id: d.id, tenantId, isDeleted: false }, data: { value: correctValue } })
        fixed++
        fixes.push(`Inventory "${item.name}": value=${correctValue}`)
      })
    }
  }

  // Unbalanced posted entries are never auto-balanced with a plug account.
  // The difference may represent a missing source posting, a wrong account, or
  // a material accounting error; only source-level investigation can determine
  // the correct correction. Preserve the immutable ledger and report for review.
  const manualReview: string[] = []
  if (byTable.JournalEntry) {
    for (const d of byTable.JournalEntry) {
      const je = await db.journalEntry.findFirst({
        where: { id: d.id, tenantId, isPosted: true },
        select: { id: true, reference: true },
      })
      if (!je) continue
      manualReview.push(`JournalEntry ${je.reference || je.id}: debit/credit imbalance ${roundTo2(d.difference)} requires source-level review; no ledger line was changed.`)
    }
  }

  await writeAuditLog({
    tenantId, userId, userName,
    action: 'UPDATE',
    entityType: 'Reconciliation',
    entityId: 'remediate',
    entityName: `Database remediation: ${fixed} records fixed`,
    changes: { fixedCount: fixed, fixes: fixes.slice(0, 50), manualReviewRequired: manualReview.length, manualReview: manualReview.slice(0, 50) },
  }).catch(() => {})

  return NextResponse.json({
    success: true,
    message: `Remediation complete. ${fixed} records fixed. ${manualReview.length} journal entries require source-level review and were not auto-adjusted.`,
    fixed,
    fixes: fixes.slice(0, 50), // return first 50 fixes
    manualReviewRequired: manualReview.length,
    manualReview: manualReview.slice(0, 50)
  })
}

// Internal audit helper (used by remediate to avoid double-logging)
async function runAuditInternal(tenantId: string) {
  const discrepancies: Discrepancy[] = []

  // Sales
  const sales = await db.sale.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, invoiceNumber: true, subtotal: true, gstAmount: true, totalAmount: true, discountPercent: true, amountReceived: true, amountPaid: true, paymentStatus: true },
  })
  for (const s of sales) {
    const discountAmount = roundTo2((s.subtotal || 0) * (s.discountPercent || 0) / 100)
    const expectedTotal = roundTo2((s.subtotal || 0) - discountAmount + (s.gstAmount || 0))
    if (Math.abs((s.totalAmount || 0) - expectedTotal) > TOLERANCE) {
      discrepancies.push({ table: 'Sale', id: s.id, field: 'totalAmount', storedValue: s.totalAmount || 0, computedValue: expectedTotal, difference: roundTo2((s.totalAmount || 0) - expectedTotal), description: `Sale ${s.invoiceNumber}: totalAmount mismatch` })
    }
    if (Math.abs((s.amountReceived || 0) - (s.amountPaid || 0)) > TOLERANCE) {
      discrepancies.push({ table: 'Sale', id: s.id, field: 'amountPaid', storedValue: s.amountPaid || 0, computedValue: s.amountReceived || 0, difference: roundTo2((s.amountPaid || 0) - (s.amountReceived || 0)), description: `Sale ${s.invoiceNumber}: amountPaid ≠ amountReceived` })
    }
    const received = s.amountReceived || s.amountPaid || 0
    const total = s.totalAmount || 0
    let expectedStatus = 'PENDING'
    if (received >= total && total > 0) expectedStatus = 'RECEIVED'
    else if (received > 0) expectedStatus = 'PARTIAL'
    const normalizedStatus = (s.paymentStatus === 'PAID' ? 'RECEIVED' : s.paymentStatus === 'UNPAID' ? 'PENDING' : s.paymentStatus)
    if (normalizedStatus !== expectedStatus) {
      discrepancies.push({ table: 'Sale', id: s.id, field: 'paymentStatus', storedValue: 0, computedValue: 0, difference: 0, description: `Sale ${s.invoiceNumber}: status "${s.paymentStatus}" should be "${expectedStatus}"` })
    }
  }

  // Purchases
  const purchases = await db.purchase.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, invoiceNumber: true, subtotal: true, gstAmount: true, totalAmount: true, amountPaid: true, paymentStatus: true },
  })
  for (const p of purchases) {
    const expectedTotal = roundTo2((p.subtotal || 0) + (p.gstAmount || 0))
    if (Math.abs((p.totalAmount || 0) - expectedTotal) > TOLERANCE) {
      discrepancies.push({ table: 'Purchase', id: p.id, field: 'totalAmount', storedValue: p.totalAmount || 0, computedValue: expectedTotal, difference: roundTo2((p.totalAmount || 0) - expectedTotal), description: `Purchase ${p.invoiceNumber}: totalAmount mismatch` })
    }
    const paid = p.amountPaid || 0
    const total = p.totalAmount || 0
    let expectedStatus = 'UNPAID'
    if (paid >= total && total > 0) expectedStatus = 'PAID'
    else if (paid > 0) expectedStatus = 'PARTIAL'
    if (p.paymentStatus !== expectedStatus) {
      discrepancies.push({ table: 'Purchase', id: p.id, field: 'paymentStatus', storedValue: 0, computedValue: 0, difference: 0, description: `Purchase ${p.invoiceNumber}: status "${p.paymentStatus}" should be "${expectedStatus}"` })
    }
  }

  // Debtors
  const debtors = await db.debtor.findMany({ where: { tenantId, isDeleted: false }, select: { id: true, name: true, openingBalance: true, currentBalance: true } })
  const outstandingSales = await db.sale.findMany({ where: { tenantId, isDeleted: false, paymentStatus: { not: 'RECEIVED' } }, select: { partyName: true, totalAmount: true, amountReceived: true, amountPaid: true } })
  const receivableByParty: Record<string, number> = {}
  for (const s of outstandingSales) {
    const due = (s.totalAmount || 0) - (s.amountReceived || s.amountPaid || 0)
    if (due > 0) receivableByParty[s.partyName] = (receivableByParty[s.partyName] || 0) + due
  }
  for (const d of debtors) {
    const expectedBalance = roundTo2((receivableByParty[d.name] || 0) + (d.openingBalance || 0))
    if (Math.abs((d.currentBalance || 0) - expectedBalance) > TOLERANCE) {
      discrepancies.push({ table: 'Debtor', id: d.id, field: 'currentBalance', storedValue: d.currentBalance || 0, computedValue: expectedBalance, difference: roundTo2((d.currentBalance || 0) - expectedBalance), description: `Debtor "${d.name}": currentBalance mismatch` })
    }
  }

  // Creditors
  const creditors = await db.creditor.findMany({ where: { tenantId, isDeleted: false }, select: { id: true, name: true, openingBalance: true, currentBalance: true } })
  const outstandingPurchases = await db.purchase.findMany({ where: { tenantId, isDeleted: false, paymentStatus: { not: 'PAID' } }, select: { partyName: true, totalAmount: true, amountPaid: true } })
  const payableByParty: Record<string, number> = {}
  for (const p of outstandingPurchases) {
    const due = (p.totalAmount || 0) - (p.amountPaid || 0)
    if (due > 0) payableByParty[p.partyName] = (payableByParty[p.partyName] || 0) + due
  }
  for (const c of creditors) {
    const expectedBalance = roundTo2((payableByParty[c.name] || 0) + (c.openingBalance || 0))
    if (Math.abs((c.currentBalance || 0) - expectedBalance) > TOLERANCE) {
      discrepancies.push({ table: 'Creditor', id: c.id, field: 'currentBalance', storedValue: c.currentBalance || 0, computedValue: expectedBalance, difference: roundTo2((c.currentBalance || 0) - expectedBalance), description: `Creditor "${c.name}": currentBalance mismatch` })
    }
  }

  discrepancies.push(...await auditOpeningBalanceJournals(db, tenantId))

  // GL integrity
  const journalEntries = await db.journalEntry.findMany({ where: { tenantId, isPosted: true }, include: { lines: { select: { debit: true, credit: true } } } })
  for (const je of journalEntries) {
    const totalDebits = roundTo2(je.lines.reduce((s, l) => s + (l.debit || 0), 0))
    const totalCredits = roundTo2(je.lines.reduce((s, l) => s + (l.credit || 0), 0))
    if (Math.abs(totalDebits - totalCredits) > TOLERANCE) {
      discrepancies.push({ table: 'JournalEntry', id: je.id, field: 'balance', storedValue: totalDebits, computedValue: totalCredits, difference: roundTo2(totalDebits - totalCredits), description: `JE ${je.reference || je.id.slice(0, 8)}: debits ≠ credits` })
    }
  }

  // Inventory
  const inventory = await db.inventoryItem.findMany({ where: { tenantId, isDeleted: false }, select: { id: true, name: true, currentStock: true, purchasePrice: true, value: true } })
  for (const item of inventory) {
    const expectedValue = roundTo2((item.currentStock || 0) * (item.purchasePrice || 0))
    if (Math.abs((item.value || 0) - expectedValue) > TOLERANCE) {
      discrepancies.push({ table: 'InventoryItem', id: item.id, field: 'value', storedValue: item.value || 0, computedValue: expectedValue, difference: roundTo2((item.value || 0) - expectedValue), description: `Item "${item.name}": value mismatch` })
    }
  }

  return { discrepancies }
}

// =====================================================================
// v6.28.11: Repair Sale Journal Entries
// =====================================================================
// Fixes the GL desynchronization caused by the v6.28.2-v6.28.6 GST
// back-calculation bug. For each SALE-type JE:
//
//   1. Looks up the corresponding Sale record
//   2. Recalculates the correct amounts:
//      - gstAmount=0: Cr Sales Revenue = totalAmount (no GST line)
//      - gstAmount>0: Cr Sales Revenue = subtotal, Cr GST = gstAmount
//   3. Compares with the currently posted JE lines
//   4. If they differ, updates the JournalEntryLines directly
//
// This is a DIRECT data repair — it modifies the stored JE lines in place
// rather than creating reversing entries. This is appropriate because the
// original JEs were mathematically wrong (not just accounting entries that
// need reversal). The repair makes the GL match the Sale Register exactly.
//
// For INV-384603 (totalAmount=8000, gstAmount=0, received=2000):
//   OLD (corrupted): Dr Cash=2000, Dr AR=5050, Cr Sales=7050
//   NEW (correct):   Dr Cash=2000, Dr AR=6000, Cr Sales=8000
// =====================================================================
async function runRepairSaleJEs(tenantId: string, userId: string, userName: string) {
  // Find all SALE-type JEs (not MANUAL reversals) for this tenant
  const saleJEs = await db.journalEntry.findMany({
    where: {
      tenantId,
      sourceType: 'SALE',
      isPosted: true,
    },
    include: {
      lines: { include: { account: { select: { accountCode: true } } } },
    },
  })

  const repairs: Array<{
    invoiceNumber: string
    jeId: string
    linesFixed: Array<{ accountCode: string; field: string; oldValue: number; newValue: number }>
  }> = []
  let totalLinesFixed = 0

  for (const je of saleJEs) {
    // Find the corresponding sale
    if (!je.sourceId) continue
    const sale = await db.sale.findFirst({
      where: { id: je.sourceId, tenantId, isDeleted: false },
      select: {
        invoiceNumber: true,
        totalAmount: true,
        subtotal: true,
        gstAmount: true,
        amountReceived: true,
        amountPaid: true,
        discountPercent: true,
        partyName: true,
        paymentStatus: true,
        isDeleted: true, // v6.30.0: FIX — added; was missing so `sale.isDeleted` was always undefined → reconciled soft-deleted sales too
      },
    })
    if (!sale || sale.isDeleted) continue

    // Calculate the CORRECT amounts using the v6.28.7 logic
    const amountReceived = roundTo2(sale.amountReceived || sale.amountPaid || 0)
    const amountDue = roundTo2(sale.totalAmount - amountReceived)

    // v6.28.7 logic: when gstAmount=0, credit full totalAmount to Sales Revenue
    const grossSubtotal = (sale.gstAmount || 0) > 0
      ? (sale.subtotal || roundTo2(sale.totalAmount - (sale.gstAmount || 0)))
      : sale.totalAmount

    const saleDiscountAmount = roundTo2(grossSubtotal * (sale.discountPercent || 0) / 100)

    // Build the expected line amounts by account code
    const expectedAmounts: Record<string, { debit: number; credit: number }> = {}

    // Dr Cash (10100) = amountReceived (if > 0)
    if (amountReceived > 0.01) {
      expectedAmounts['10100'] = { debit: amountReceived, credit: 0 }
    }

    // Dr Accounts Receivable (10300) = amountDue (if > 0 and not cash sale)
    const isCashSale = (sale.partyName || '').trim().toLowerCase() === 'cash'
    if (!isCashSale && amountDue > 0.01) {
      expectedAmounts['10300'] = { debit: amountDue, credit: 0 }
    }

    // Cr Sales Revenue (40100) = grossSubtotal
    expectedAmounts['40100'] = { debit: 0, credit: grossSubtotal }

    // Dr Discount Allowed (40150) = saleDiscountAmount (if > 0)
    if (saleDiscountAmount > 0.01) {
      expectedAmounts['40150'] = { debit: saleDiscountAmount, credit: 0 }
    }

    // Cr GST Payable (20200/20201/20202/20203) = gstAmount (if > 0)
    // We check all GST Payable account codes
    if ((sale.gstAmount || 0) > 0.01) {
      // The GST might be posted to any of 20200, 20201, 20202, 20203
      // We'll match whichever exists in the current JE lines
      const gstLine = je.lines.find(l =>
        l.account.accountCode === '20200' ||
        l.account.accountCode === '20201' ||
        l.account.accountCode === '20202' ||
        l.account.accountCode === '20203'
      )
      if (gstLine) {
        expectedAmounts[gstLine.account.accountCode] = { debit: 0, credit: roundTo2(sale.gstAmount || 0) }
      }
    }

    // Compare and fix each line
    const linesFixed: Array<{ accountCode: string; field: string; oldValue: number; newValue: number }> = []

    for (const line of je.lines) {
      const code = line.account.accountCode
      const expected = expectedAmounts[code]
      if (!expected) continue // Skip lines we don't manage (e.g., rounding adjustments)

      // Check debit
      if (Math.abs((line.debit || 0) - expected.debit) > TOLERANCE) {
        linesFixed.push({
          accountCode: code,
          field: 'debit',
          oldValue: line.debit || 0,
          newValue: expected.debit,
        })
      }

      // Check credit
      if (Math.abs((line.credit || 0) - expected.credit) > TOLERANCE) {
        linesFixed.push({
          accountCode: code,
          field: 'credit',
          oldValue: line.credit || 0,
          newValue: expected.credit,
        })
      }
    }

    // If any lines need fixing, apply the repair in a transaction
    if (linesFixed.length > 0) {
      await db.$transaction(async (tx) => {
        for (const fix of linesFixed) {
          const line = je.lines.find(l => l.account.accountCode === fix.accountCode)
          if (!line) continue

          const updateData: any = { updatedAt: new Date() }
          if (fix.field === 'debit') updateData.debit = fix.newValue
          if (fix.field === 'credit') updateData.credit = fix.newValue

          await tx.journalEntryLine.update({
            where: { id: line.id },
            data: updateData,
          })
        }
      })

      repairs.push({
        invoiceNumber: sale.invoiceNumber,
        jeId: je.id,
        linesFixed,
      })
      totalLinesFixed += linesFixed.length
    }
  }

  await writeAuditLog({
    tenantId, userId, userName,
    action: 'UPDATE',
    entityType: 'Reconciliation',
    entityId: 'repair-sale-jes',
    entityName: `GL repair: ${totalLinesFixed} JE lines fixed across ${repairs.length} sale(s)`,
    changes: { repairsCount: repairs.length, totalLinesFixed, repairs: repairs.slice(0, 20) },
  }).catch(() => {})

  return NextResponse.json({
    success: true,
    message: `Repair complete. Fixed ${totalLinesFixed} JE line(s) across ${repairs.length} sale(s).`,
    totalJEsScanned: saleJEs.length,
    totalJEsRepaired: repairs.length,
    totalLinesFixed,
    repairs: repairs.slice(0, 20), // Return first 20 repairs
  })
}
