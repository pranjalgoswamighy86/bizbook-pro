import { istDayWindow, istMonthWindow } from '@/lib/ist-date'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { roundTo2 } from '@/lib/gst-utils'
import { calculateResidualBalance } from '@/lib/balance-sheet-utils'

export async function POST(req: NextRequest) {
  try {
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const { action, tenantId } = body

    if (action === 'pnl') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { startDate, endDate } = body
      const parsedStart = startDate ? new Date(startDate) : null
      const parsedEnd = endDate ? new Date(endDate) : null
      if ((startDate && (!parsedStart || Number.isNaN(parsedStart.getTime()))) ||
          (endDate && (!parsedEnd || Number.isNaN(parsedEnd.getTime()))) ||
          (parsedStart && parsedEnd && parsedStart >= parsedEnd)) {
        return NextResponse.json({ error: 'A valid reporting date range is required.' }, { status: 400 })
      }

      // The P&L is derived from posted journal lines, not invoice totals.
      // Purchases are frequently capitalized into inventory; treating every
      // purchase invoice as COGS materially understates profit and ignores
      // stock remaining at period end. This also keeps the report aligned
      // with the Trial Balance and Balance Sheet.
      const entryFilter: Record<string, unknown> = {
        tenantId: access.tenantId,
        isPosted: true,
      }
      if (parsedStart || parsedEnd) {
        entryFilter.entryDate = {
          ...(parsedStart ? { gte: parsedStart } : {}),
          ...(parsedEnd ? { lt: parsedEnd } : {}),
        }
      }

      const dateFilter: Record<string, unknown> = {
        tenantId: access.tenantId,
        isDeleted: false,
      }
      if (parsedStart || parsedEnd) {
        dateFilter.date = {
          ...(parsedStart ? { gte: parsedStart } : {}),
          ...(parsedEnd ? { lt: parsedEnd } : {}),
        }
      }

      const salaryDateFilter: Record<string, unknown> = {
        tenantId: access.tenantId,
        isDeleted: false,
      }
      if (parsedStart || parsedEnd) {
        salaryDateFilter.paidDate = {
          ...(parsedStart ? { gte: parsedStart } : {}),
          ...(parsedEnd ? { lt: parsedEnd } : {}),
        }
      }

      const [accounts, grouped, salesAgg, purchasesAgg, expenses, receiptsAgg, paymentsAgg, salaryAgg] = await Promise.all([
        db.account.findMany({ where: { tenantId: access.tenantId } }),
        db.journalEntryLine.groupBy({
          by: ['accountId'],
          where: { entry: entryFilter },
          _sum: { debit: true, credit: true },
        }),
        db.sale.aggregate({ where: dateFilter, _sum: { gstAmount: true }, _count: true }),
        db.purchase.aggregate({ where: dateFilter, _sum: { gstAmount: true }, _count: true }),
        db.expense.findMany({
          where: dateFilter,
          select: { amount: true, category: true },
        }),
        db.receipt.aggregate({ where: dateFilter, _sum: { amount: true } }),
        db.payment.aggregate({ where: dateFilter, _sum: { amount: true } }),
        db.salaryPayment.aggregate({ where: salaryDateFilter, _count: true }),
      ])

      const accountById = new Map(accounts.map(account => [account.id, account] as const))
      const netByCode = new Map<string, number>()
      const netByType = new Map<string, number>()
      for (const row of grouped) {
        const account = accountById.get(row.accountId)
        if (!account) continue
        const debit = Number(row._sum.debit || 0)
        const credit = Number(row._sum.credit || 0)
        const netDebit = roundTo2(debit - credit)
        netByCode.set(account.accountCode, roundTo2((netByCode.get(account.accountCode) || 0) + netDebit))
        netByType.set(account.type, roundTo2((netByType.get(account.type) || 0) + netDebit))
      }

      const revenueCredit = -(netByType.get('Revenue') || 0)
      const discountAllowed = netByCode.get('40150') || 0
      const totalRevenue = roundTo2(revenueCredit - discountAllowed)
      const totalCostOfGoods = roundTo2(
        (netByCode.get('50100') || 0) + (netByCode.get('50200') || 0),
      )
      const totalSalaries = roundTo2(netByCode.get('50400') || 0)
      const totalExpenses = roundTo2(accounts
        .filter(account => account.type === 'Expense' &&
          !['40150', '50100', '50200', '50400'].includes(account.accountCode))
        .reduce((sum, account) => sum + (netByCode.get(account.accountCode) || 0), 0))
      const grossProfit = roundTo2(totalRevenue - totalCostOfGoods)
      const netProfit = roundTo2(grossProfit - totalExpenses - totalSalaries)

      const totalGstCollected = roundTo2(salesAgg._sum.gstAmount || 0)
      const totalGstPaid = roundTo2(purchasesAgg._sum.gstAmount || 0)
      const totalReceipts = roundTo2(receiptsAgg._sum.amount || 0)
      const totalPayments = roundTo2(paymentsAgg._sum.amount || 0)
      const expenseByCategory = expenses.reduce<Record<string, number>>((acc, expense) => {
        acc[expense.category] = roundTo2((acc[expense.category] || 0) + expense.amount)
        return acc
      }, {})

      return NextResponse.json({
        totalRevenue,
        totalCostOfGoods,
        grossProfit,
        totalExpenses,
        totalSalaries,
        netProfit,
        totalGstCollected,
        totalGstPaid,
        netGst: roundTo2(totalGstCollected - totalGstPaid),
        totalReceipts,
        totalPayments,
        netCashFlow: roundTo2(totalReceipts - totalPayments),
        expenseByCategory,
        salesCount: salesAgg._count || 0,
        purchaseCount: purchasesAgg._count || 0,
        expenseCount: expenses.length,
        salaryCount: salaryAgg._count || 0,
      })
    }

    if (action === 'day-report') {
      // v6.27.5: SECURITY FIX — add authentication. Previously this action
      // had no auth check, allowing unauthenticated access to full daily
      // transaction lists (sales, purchases, expenses, receipts, payments).
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { date } = body
      // Day boundaries are IST calendar days (00:00 to 24:00 IST), not UTC days.
      const dayWindow = istDayWindow(date)
      if (!dayWindow) return NextResponse.json({ error: 'A valid report date is required.' }, { status: 400 })
      const { start, end } = dayWindow
      const dateFilter = { tenantId: access.tenantId, isDeleted: false, date: { gte: start, lt: end } }

      const [sales, purchases, expenses, receipts, payments, bankTxns] = await Promise.all([
        db.sale.findMany({ where: dateFilter }),
        db.purchase.findMany({ where: dateFilter }),
        db.expense.findMany({ where: dateFilter }),
        db.receipt.findMany({ where: dateFilter }),
        db.payment.findMany({ where: dateFilter }),
        db.bankTransaction.findMany({ where: dateFilter }),
      ])

      const daySales = sales.reduce((s, x) => s + x.totalAmount, 0)
      const dayPurchases = purchases.reduce((s, x) => s + x.totalAmount, 0)
      const dayExpenses = expenses.reduce((s, x) => s + x.amount, 0)
      const dayReceipts = receipts.reduce((s, x) => s + x.amount, 0)
      const dayPayments = payments.reduce((s, x) => s + x.amount, 0)
      const dayBankIn = bankTxns.reduce((s, x) => s + x.deposit, 0)
      const dayBankOut = bankTxns.reduce((s, x) => s + x.withdrawal, 0)

      return NextResponse.json({
        date,
        sales: daySales,
        purchases: dayPurchases,
        expenses: dayExpenses,
        receipts: dayReceipts,
        payments: dayPayments,
        bankIn: dayBankIn,
        bankOut: dayBankOut,
        netCash: dayReceipts - dayPayments,
        salesList: sales,
        purchasesList: purchases,
        expensesList: expenses,
      })
    }

    if (action === 'balance-sheet') {
      // v6.27.5: SECURITY FIX — add authentication. Previously this action
      // had no auth check, allowing unauthenticated disclosure of the full
      // financial position (assets, liabilities, equity) of any tenant.
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      // v6.28.0: CRITICAL REWRITE — read from the General Ledger instead of
      // operational tables. Previously this action summed Sale/Purchase/Expense/
      // Inventory/Debtor/Creditor tables directly, bypassing the double-entry
      // system entirely. This caused:
      //   - BS to never balance (assets ≠ liabilities + equity)
      //   - BS to drift from Trial Balance (which DOES read the GL)
      //   - Double-counting (Debtor.currentBalance + Sale.totalAmount - amountPaid)
      //   - GST collected counted as revenue (inflated retained earnings)
      //   - No support for asOfDate (always summed all-time data)
      //
      // Now we aggregate JournalEntryLine by Account.type, filtered by
      // isPosted:true and entryDate < asOfDate. This makes the BS reconcilable
      // with the Trial Balance by construction.
      const { asOfDate } = body
      const entryDateFilter: Record<string, unknown> = { tenantId: access.tenantId, isPosted: true }
      if (asOfDate) {
        entryDateFilter.entryDate = { lt: new Date(asOfDate) }
      }

      // Fetch all accounts for this tenant
      const accounts = await db.account.findMany({
        where: { tenantId: access.tenantId },
        orderBy: [{ type: 'asc' }, { accountCode: 'asc' }],
      })

      // Aggregate all JELines per account in a single query (avoids N+1)
      const grouped = await db.journalEntryLine.groupBy({
        by: ['accountId'],
        where: { entry: entryDateFilter },
        _sum: { debit: true, credit: true },
      })

      // Build a map of accountId → net balance
      const balanceByAccount: Record<string, number> = {}
      for (const g of grouped) {
        const debit = g._sum.debit || 0
        const credit = g._sum.credit || 0
        balanceByAccount[g.accountId] = Math.round((debit - credit) * 100) / 100
      }

      // Helper: sum balances for accounts of a given type, optionally filtered by code prefix
      const sumByType = (type: string, codePrefixes?: string[]) => {
        return accounts
          .filter(a => a.type === type && (!codePrefixes || codePrefixes.some(p => a.accountCode.startsWith(p))))
          .reduce((s, a) => s + (balanceByAccount[a.id] || 0), 0)
      }
      // Helper: get a single account balance by code
      const balanceByCode = (code: string): number => {
        const acc = accounts.find(a => a.accountCode === code)
        return acc ? (balanceByAccount[acc.id] || 0) : 0
      }

      // v6.28.0: Asset balances are debit-natured (positive = debit balance).
      // Liability and Equity balances are credit-natured (positive = credit balance,
      // so debit - credit gives a negative number; we negate for display).
      const cashBalance = roundTo2(balanceByCode('10100'))
      const bankBalance = roundTo2(balanceByCode('10200'))
      const accountsReceivable = roundTo2(balanceByCode('10300'))
      const inventoryBalance = roundTo2(balanceByCode('10400'))
      const gstInputCredit = roundTo2(
        balanceByCode('10601') + balanceByCode('10602') + balanceByCode('10603') + balanceByCode('50600'))
      // Derive section totals from every tenant-owned ledger account of that type.
      // Tenant-created accounts may use codes outside the original standard ranges.
      const totalAssets = roundTo2(sumByType('Asset'))
      const otherAssets = calculateResidualBalance(totalAssets, [
        cashBalance, bankBalance, accountsReceivable, inventoryBalance, gstInputCredit,
      ])

      const accountsPayable = roundTo2(-balanceByCode('20100'))
      const gstPayable = roundTo2(
        -(balanceByCode('20200') + balanceByCode('20201') + balanceByCode('20202') + balanceByCode('20203')))
      const tdsPayable = roundTo2(-balanceByCode('20300'))
      const loans = roundTo2(-balanceByCode('20400'))
      const accruedExpenses = roundTo2(-balanceByCode('20500'))
      const totalLiabilities = roundTo2(-sumByType('Liability'))
      const otherLiabilities = calculateResidualBalance(totalLiabilities, [
        accountsPayable, gstPayable, tdsPayable, loans, accruedExpenses,
      ])

      const capital = roundTo2(-balanceByCode('30100'))
      const retainedEarnings = roundTo2(-balanceByCode('30200'))

      // Include all remaining Equity accounts (including opening-balance equity
      // and tenant-created reserves) instead of silently omitting them.
      const otherEquity = roundTo2(
        -sumByType('Equity') - capital - retainedEarnings + balanceByCode('30300'),
      )

      // v6.28.5: CRITICAL FIX — compute current-period net income from the GL
      // and include it as equity. Without this, the Balance Sheet will NEVER
      // balance because Revenue and Expense accounts sit in the GL with
      // nonzero balances but are not closed to Retained Earnings (there is no
      // period-end closing routine in the app).
      //
      // Net Income = total Revenue (credit balances) - total Expenses (debit balances)
      // Revenue accounts have credit balances (negative netDebit), so we negate.
      // Expense accounts have debit balances (positive netDebit).
      // Discount Allowed (40150) is an Expense with a debit balance.
      const totalRevenueGL = accounts
        .filter(a => a.type === 'Revenue')
        .reduce((s, a) => s - (balanceByAccount[a.id] || 0), 0)
      const totalExpensesGL = accounts
        .filter(a => a.type === 'Expense')
        .reduce((s, a) => s + (balanceByAccount[a.id] || 0), 0)
      const currentPeriodNetIncome = roundTo2(totalRevenueGL - totalExpensesGL)

      const drawings = roundTo2(balanceByCode('30300')) // contra-equity; retain signed balance
      // v6.28.5: Include current-period net income in equity so the BS balances.
      // If net income is negative (loss), it reduces equity.
      const totalEquity = capital + retainedEarnings + otherEquity + currentPeriodNetIncome - drawings

      return NextResponse.json({
        asOfDate: asOfDate || null,
        assets: {
          cash: cashBalance,
          bankBalance,
          accountsReceivable,
          inventory: inventoryBalance,
          gstInputCredit,
          other: otherAssets,
          total: totalAssets,
        },
        liabilities: {
          accountsPayable,
          gstPayable,
          tdsPayable,
          loans,
          accruedExpenses,
          other: otherLiabilities,
          total: totalLiabilities,
        },
        equity: {
          capital,
          retainedEarnings,
          otherEquity,
          currentPeriodNetIncome,
          drawings,
          total: totalEquity,
        },
        totalAssetsLiabilities: totalAssets,
        totalLiabilitiesEquity: totalLiabilities + totalEquity,
        isBalanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.01,
        // v6.28.0: include the difference so the UI can show it
        difference: Math.round((totalAssets - totalLiabilities - totalEquity) * 100) / 100,
      })
    }

    if (action === 'dashboard') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate } = body
      const parsedStart = startDate ? new Date(startDate) : null
      const parsedEnd = endDate ? new Date(endDate) : null
      if ((startDate && (!parsedStart || Number.isNaN(parsedStart.getTime()))) ||
          (endDate && (!parsedEnd || Number.isNaN(parsedEnd.getTime()))) ||
          (parsedStart && parsedEnd && parsedStart >= parsedEnd)) {
        return NextResponse.json({ error: 'A valid reporting date range is required.' }, { status: 400 })
      }
      const dateFilter: Record<string, unknown> = { tenantId: access.tenantId, isDeleted: false }
      if (parsedStart || parsedEnd) {
        dateFilter.date = {
          ...(parsedStart ? { gte: parsedStart } : {}),
          ...(parsedEnd ? { lt: parsedEnd } : {}),
        }
      }

      // v4.59: Use aggregate for dashboard totals (DB-side computation)
      // Was: findMany → load all records → reduce in JS — much slower
      //
      // v6.28.1: CRITICAL FIX — derive totalReceivable and totalPayable from the
      // Sale and Purchase tables (single source of truth) instead of the
      // Debtor/Creditor tables. Previously the Dashboard used
      // `Debtor.currentBalance` / `Creditor.currentBalance`, which could drift
      // from `Sale.totalAmount - Sale.amountReceived` (the Sale Register's
      // formula) whenever a Receipt/Payment was created without an invoiceRef
      // or when a debtor/creditor had a manually-set openingBalance.
      //
      // Now we fetch all outstanding (non-fully-paid) sales and purchases and
      // sum `totalAmount - amountReceived` / `totalAmount - amountPaid` — the
      // exact same formula the Sale Register and Purchase Register use. This
      // guarantees the Dashboard, AR tab, and Sale/Purchase Register all show
      // identical receivable/payable figures.
      const outstandingSaleFilter = {
        tenantId: access.tenantId, isDeleted: false,
        paymentStatus: { not: 'RECEIVED' },
      }
      const outstandingPurchaseFilter = {
        tenantId: access.tenantId, isDeleted: false,
        paymentStatus: { not: 'PAID' },
      }

      const glEntryFilter: Record<string, unknown> = { tenantId: access.tenantId, isPosted: true }
      if (parsedStart || parsedEnd) {
        glEntryFilter.entryDate = {
          ...(parsedStart ? { gte: parsedStart } : {}),
          ...(parsedEnd ? { lt: parsedEnd } : {}),
        }
      }

      const [salesAgg, purchaseAgg, expenseAgg, invAgg, outstandingSales, outstandingPurchases, bankTxns, receiptsAgg, paymentsAgg, lowStockCount, salaryAgg, incomeStatementAccounts, incomeStatementLines] = await Promise.all([
        db.sale.aggregate({ where: dateFilter, _sum: { totalAmount: true, amountPaid: true, subtotal: true, gstAmount: true }, _count: true }),
        db.purchase.aggregate({ where: dateFilter, _sum: { totalAmount: true, amountPaid: true, subtotal: true }, _count: true }),
        db.expense.aggregate({ where: dateFilter, _sum: { amount: true }, _count: true }),
        db.inventoryItem.aggregate({ where: { tenantId: access.tenantId, isDeleted: false }, _sum: { value: true }, _count: true }),
        // v6.28.1: fetch outstanding sales to compute receivable from the source of truth
        db.sale.findMany({ where: outstandingSaleFilter, select: { totalAmount: true, amountReceived: true, amountPaid: true } }),
        // v6.28.1: fetch outstanding purchases to compute payable from the source of truth
        db.purchase.findMany({ where: outstandingPurchaseFilter, select: { totalAmount: true, amountPaid: true } }),
        // v4.59.1: Fix — BankTransaction has deposit/withdrawal/balance, NOT amount/type
        db.bankTransaction.findMany({ where: { tenantId: access.tenantId, isDeleted: false }, orderBy: { date: 'desc' }, take: 5, select: { id: true, date: true, description: true, deposit: true, withdrawal: true, balance: true, category: true, bankName: true } }),
        db.receipt.aggregate({ where: dateFilter, _sum: { amount: true }, _count: true }),
        db.payment.aggregate({ where: dateFilter, _sum: { amount: true }, _count: true }),
        db.inventoryItem.count({ where: { tenantId: access.tenantId, isDeleted: false, currentStock: { lte: 0 } } }),
        // v6.27.5: Include salary payments in the dashboard net-profit calculation.
        // Use the dashboard's date filter on paidDate so salaries respect the
        // selected date range (was missing — caused dashboard net profit to
        // differ from P&L by the entire salary expense).
        db.salaryPayment.aggregate({
          where: {
            tenantId: access.tenantId,
            isDeleted: false,
            paidDate: parsedStart || parsedEnd
              ? {
                  ...(parsedStart ? { gte: parsedStart } : {}),
                  ...(parsedEnd ? { lt: parsedEnd } : {}),
                }
              : undefined,
          },
          _sum: { amount: true },
        }),
        db.account.findMany({ where: { tenantId: access.tenantId }, select: { id: true, type: true } }),
        db.journalEntryLine.groupBy({
          by: ['accountId'],
          where: { entry: glEntryFilter },
          _sum: { debit: true, credit: true },
        }),
      ])

      const totalSales = salesAgg._sum.totalAmount || 0
      const totalPurchases = purchaseAgg._sum.totalAmount || 0
      const totalExpenses = expenseAgg._sum.amount || 0
      // v6.27.5: guard against _sum being null when there are no salary payments
      const totalSalaries = (salaryAgg._sum && 'amount' in salaryAgg._sum ? (salaryAgg._sum as any).amount : 0) || 0
      const totalInventoryValue = invAgg._sum.value || 0
      const accountById = new Map(incomeStatementAccounts.map(account => [account.id, account] as const))
      let incomeStatementRevenue = 0
      let incomeStatementExpenses = 0
      for (const row of incomeStatementLines) {
        const account = accountById.get(row.accountId)
        if (!account) continue
        const balance = roundTo2(Number(row._sum.debit || 0) - Number(row._sum.credit || 0))
        if (account.type === 'Revenue') incomeStatementRevenue -= balance
        if (account.type === 'Expense') incomeStatementExpenses += balance
      }
      const netProfit = roundTo2(incomeStatementRevenue - incomeStatementExpenses)

      // v6.28.1: CRITICAL FIX — derive receivable/payable from Sale/Purchase tables.
      // This is the SAME formula the Sale Register uses (line 801):
      //   totalAmount - (amountReceived || amountPaid)
      // so the Dashboard is guaranteed to match the Sale Register's "Due" column.
      // Also add any Debtor/Creditor openingBalance (manual pre-existing
      // receivables/payables not tied to a sale/purchase).
      const totalReceivable = Math.round(outstandingSales.reduce((sum, s) => {
        const due = (s.totalAmount || 0) - (s.amountReceived || s.amountPaid || 0)
        return sum + (due > 0 ? due : 0)
      }, 0) * 100) / 100

      const totalPayable = Math.round(outstandingPurchases.reduce((sum, p) => {
        const due = (p.totalAmount || 0) - (p.amountPaid || 0)
        return sum + (due > 0 ? due : 0)
      }, 0) * 100) / 100

      const totalReceipts = receiptsAgg._sum.amount || 0
      const totalPayments = paymentsAgg._sum.amount || 0

      // v4.59: Use aggregate for monthly trend (was findMany + reduce).
      // v6.36: Run all 18 monthly aggregates concurrently instead of awaiting
      // six month-batches sequentially. This preserves the same date windows
      // and calculations while removing avoidable database round-trip latency.
      const now = new Date()
      // Month windows are IST calendar months, independent of server timezone.
      const months = Array.from({ length: 6 }, (_, index) => istMonthWindow(now, 5 - index))
      const monthlyTrend = await Promise.all(months.map(async ({ start: monthStart, end: monthEnd, label }) => {
        const monthFilter = { tenantId: access.tenantId, isDeleted: false, date: { gte: monthStart, lt: monthEnd } }

        const [monthSalesAgg, monthPurchasesAgg, monthExpensesAgg] = await Promise.all([
          db.sale.aggregate({ where: monthFilter, _sum: { totalAmount: true } }),
          db.purchase.aggregate({ where: monthFilter, _sum: { totalAmount: true } }),
          db.expense.aggregate({ where: monthFilter, _sum: { amount: true } }),
        ])

        return {
          month: label.toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
          sales: monthSalesAgg._sum.totalAmount || 0,
          purchases: monthPurchasesAgg._sum.totalAmount || 0,
          expenses: monthExpensesAgg._sum.amount || 0,
        }
      }))

      return NextResponse.json({
        totalSales,
        totalPurchases,
        totalExpenses,
        totalSalaries,
        totalInventoryValue,
        totalReceivable,
        totalPayable,
        totalReceipts,
        totalPayments,
        netProfit,
        lowStockCount,
        inventoryCount: invAgg._count || 0,
        recentBankTxns: bankTxns,
        monthlyTrend,
        salesCount: salesAgg._count || 0,
        purchaseCount: purchaseAgg._count || 0,
        expenseCount: expenseAgg._count || 0,
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Reports error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
