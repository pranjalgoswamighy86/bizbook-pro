import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { assertJEBalance } from '@/lib/je-balance'
import { roundTo2 } from '@/lib/gst-utils'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

// Journal Entries API — Double-entry bookkeeping core
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'No business selected' }, { status: 400 })
    }

    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { entryDate, reference, description, lines, sourceType, sourceId, createdBy } = body

      if (!entryDate || !description || !lines || !Array.isArray(lines) || lines.length < 2) {
        return NextResponse.json({ error: 'Entry date, description, and at least 2 lines are required' }, { status: 400 })
      }

      // Validate double-entry: sum of debits must equal sum of credits
      const totalDebits = lines.reduce((s: number, l: { debit?: number }) => s + (l.debit || 0), 0)
      const totalCredits = lines.reduce((s: number, l: { credit?: number }) => s + (l.credit || 0), 0)
      const tolerance = 0.01
      if (Math.abs(totalDebits - totalCredits) > tolerance) {
        return NextResponse.json({
          error: `Double-entry violation: Debits (${totalDebits.toFixed(2)}) must equal Credits (${totalCredits.toFixed(2)})`
        }, { status: 400 })
      }

      // Validate all account IDs exist
      const accountIds = lines.map((l: { accountId: string }) => l.accountId)
      const accounts = await db.account.findMany({ where: { id: { in: accountIds }, tenantId } })
      if (accounts.length !== accountIds.length) {
        const foundIds = new Set(accounts.map(a => a.id))
        const missing = accountIds.filter((id: string) => !foundIds.has(id))
        return NextResponse.json({ error: `Invalid account IDs: ${missing.join(', ')}` }, { status: 400 })
      }

      // Check for inactive accounts
      const inactiveAccounts = accounts.filter(a => !a.isActive)
      if (inactiveAccounts.length > 0) {
        return NextResponse.json({
          error: `Inactive accounts used: ${inactiveAccounts.map(a => a.name).join(', ')}. Reactivate them first.`
        }, { status: 400 })
      }

      const entry = await db.journalEntry.create({
        data: {
          entryDate: new Date(entryDate),
          reference: reference || null,
          description,
          sourceType: sourceType || 'MANUAL',
          sourceId: sourceId || null,
          isPosted: true,
          tenantId,
          createdBy: createdBy || null,
          lines: {
            create: lines.map((l: { accountId: string; debit?: number; credit?: number; description?: string }) => ({
              accountId: l.accountId,
              debit: l.debit || 0,
              credit: l.credit || 0,
              description: l.description || null,
            }))
          }
        },
        include: { lines: { include: { account: true } } }
      })

      return NextResponse.json({ entry })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate, search, sourceType, accountId } = body
      const where: Record<string, unknown> = { tenantId }

      if (startDate && endDate) {
        where.entryDate = { gte: new Date(startDate), lt: new Date(endDate) }
      }
      if (search) {
        where.OR = [
          { description: { contains: search } },
          { reference: { contains: search } },
        ]
      }
      if (sourceType) {
        where.sourceType = sourceType
      }
      if (accountId) {
        where.lines = { some: { accountId } }
      }

      const entries = await db.journalEntry.findMany({
        where,
        include: {
          lines: {
            include: { account: true },
            orderBy: { id: 'asc' as const }
          }
        },
        orderBy: { entryDate: 'desc' },
      })

      return NextResponse.json({ entries })
    }

    if (action === 'get') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      if (!id) return NextResponse.json({ error: 'Entry ID required' }, { status: 400 })

      const entry = await db.journalEntry.findUnique({
        where: { id },
        include: { lines: { include: { account: true }, orderBy: { id: 'asc' as const } } }
      })

      if (!entry || entry.tenantId !== tenantId) {
        return NextResponse.json({ error: 'Entry not found' }, { status: 404 })
      }

      return NextResponse.json({ entry })
    }

    if (action === 'reverse') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Reversals are immutable, but the operation itself must be idempotent.
      // A retry or concurrent double-click must never post a second reversal.
      const { id, reason } = body
      if (!id) return NextResponse.json({ error: 'Entry ID required' }, { status: 400 })

      const reversalResult = await db.$transaction(async (tx) => {
        const originalEntry = await tx.journalEntry.findFirst({
          where: { id, tenantId },
          include: { lines: true },
        })

        if (!originalEntry) return { error: 'NOT_FOUND' as const }
        if (!originalEntry.isPosted) return { error: 'UNPOSTED' as const }
        if (originalEntry.lines.length < 2) return { error: 'INVALID_LINES' as const }

        const invalidLine = originalEntry.lines.some((line) => {
          const debit = Number(line.debit)
          const credit = Number(line.credit)
          return !Number.isFinite(debit) || !Number.isFinite(credit)
            || debit < 0 || credit < 0
            || (debit > 0 && credit > 0)
        })
        if (invalidLine) return { error: 'INVALID_LINES' as const }

        const originalLines = originalEntry.lines.map((line) => ({
          accountId: line.accountId,
          debit: roundTo2(Number(line.debit)),
          credit: roundTo2(Number(line.credit)),
          description: line.description ?? undefined,
        }))
        try {
          assertJEBalance(originalLines, `Journal entry ${originalEntry.id} reversal`)
        } catch {
          return { error: 'UNBALANCED' as const }
        }

        // New reversals carry sourceId=original.id. Also recognize legacy
        // reversals (which had no sourceId) by matching their swapped lines.
        const existingBySource = await tx.journalEntry.findFirst({
          where: { tenantId, sourceType: 'MANUAL', sourceId: originalEntry.id },
          include: { lines: true },
        })
        if (existingBySource) return { entry: existingBySource, alreadyReversed: true as const }

        const legacyReference = `REVERSAL-${originalEntry.reference || originalEntry.id.slice(0, 8)}`
        const possibleLegacyReversals = await tx.journalEntry.findMany({
          where: {
            tenantId,
            sourceType: 'MANUAL',
            reference: { in: [legacyReference, `REVERSAL-${originalEntry.id}`] },
          },
          include: { lines: true },
        })
        const isExactLegacyReversal = possibleLegacyReversals.find((candidate) => {
          if (candidate.lines.length !== originalLines.length) return false
          const expected = originalLines.map((line) =>
            `${line.accountId}:${line.credit.toFixed(2)}:${line.debit.toFixed(2)}`,
          ).sort()
          const actual = candidate.lines.map((line) =>
            `${line.accountId}:${roundTo2(Number(line.debit)).toFixed(2)}:${roundTo2(Number(line.credit)).toFixed(2)}`,
          ).sort()
          return expected.every((line, index) => line === actual[index])
        })
        if (isExactLegacyReversal) {
          return { entry: isExactLegacyReversal, alreadyReversed: true as const }
        }

        const reversalLines = originalLines.map((line) => ({
          accountId: line.accountId,
          debit: line.credit,
          credit: line.debit,
          description: `Reversal: ${line.description || ''}`,
        }))
        assertJEBalance(reversalLines, `Reversal of journal entry ${originalEntry.id}`)

        const reverseEntry = await tx.journalEntry.create({
          data: {
            entryDate: new Date(),
            reference: `REVERSAL-${originalEntry.id}`,
            description: reason || `Reversal of entry: ${originalEntry.description}`,
            sourceType: 'MANUAL',
            sourceId: originalEntry.id,
            isPosted: true,
            tenantId,
            createdBy: access.userId,
            lines: { create: reversalLines },
          },
          include: { lines: { include: { account: true } } },
        })
        return { entry: reverseEntry, alreadyReversed: false as const }
      }, { isolationLevel: 'Serializable' })

      if ('error' in reversalResult) {
        if (reversalResult.error === 'NOT_FOUND') return NextResponse.json({ error: 'Entry not found' }, { status: 404 })
        if (reversalResult.error === 'UNPOSTED') return NextResponse.json({ error: 'Cannot reverse an unposted entry' }, { status: 400 })
        if (reversalResult.error === 'UNBALANCED') return NextResponse.json({ error: 'Cannot reverse an unbalanced journal entry. Correct the source entry first.', code: 'JOURNAL_ENTRY_UNBALANCED' }, { status: 422 })
        return NextResponse.json({ error: 'Cannot reverse a journal entry with invalid debit/credit lines.', code: 'JOURNAL_ENTRY_INVALID_LINES' }, { status: 422 })
      }

      return NextResponse.json({
        entry: reversalResult.entry,
        alreadyReversed: reversalResult.alreadyReversed,
      })
    }

    if (action === 'auto-post-sale') {
      // Auto-generate journal entry when a sale is created
      const { saleId, saleData } = body
      if (!saleId || !saleData) {
        return NextResponse.json({ error: 'Sale ID and data required' }, { status: 400 })
      }

      // Check if journal entry already exists for this sale
      const existing = await db.journalEntry.findFirst({
        where: { sourceType: 'SALE', sourceId: saleId, tenantId }
      })
      if (existing) {
        return NextResponse.json({ entry: existing, message: 'Journal entry already exists for this sale' })
      }

      // Get or create required accounts
      const accounts = await db.account.findMany({ where: { tenantId } })
      const findAccount = (code: string) => accounts.find(a => a.accountCode === code)

      // We need: Debtors/Cash (debit), Sales Revenue (credit), GST Payable (credit)
      let debtorsAccount = findAccount('10300')
      let cashAccount = findAccount('10100')
      let salesAccount = findAccount('40100')
      let gstPayableAccount = findAccount('20200')

      // Create missing accounts on the fly
      if (!debtorsAccount) {
        debtorsAccount = await db.account.create({ data: { accountCode: '10300', name: 'Accounts Receivable', type: 'Asset', tenantId } })
      }
      if (!cashAccount) {
        cashAccount = await db.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId } })
      }
      if (!salesAccount) {
        salesAccount = await db.account.create({ data: { accountCode: '40100', name: 'Sales Revenue', type: 'Revenue', tenantId } })
      }
      if (!gstPayableAccount) {
        gstPayableAccount = await db.account.create({ data: { accountCode: '20200', name: 'GST Payable', type: 'Liability', tenantId } })
      }

      const isCash = (saleData.partyName || '').trim().toLowerCase() === 'cash'
      const lines: { accountId: string; debit: number; credit: number; description: string }[] = []

      // v6.30.2: ACCOUNTING FIX — this route posted unbalanced JEs for any sale
      // with discountPercent > 0. The JE was Dr totalAmount / Cr (subtotal +
      // gstAmount), but totalAmount = subtotal - discount + gst, so debits were
      // short by exactly the discount amount. This is the same bug class that
      // src/lib/gl-posting.ts was fixed for in v6.29.2 — this live API route
      // was never updated to match. Now adds a Dr Discount Allowed (40150) line
      // so Dr (totalAmount + discount) == Cr (subtotal + gstAmount).
      const discountPercent = Number(saleData.discountPercent || 0)
      const grossSubtotal = saleData.subtotal && saleData.subtotal > 0
        ? saleData.subtotal
        : (saleData.gstAmount || 0) > 0
          ? Math.round((saleData.totalAmount - (saleData.gstAmount || 0)) * 100) / 100
          : saleData.totalAmount
      const saleDiscountAmount = Math.round(grossSubtotal * discountPercent / 100 * 100) / 100

      // Debit: Cash or Debtors
      lines.push({
        accountId: isCash ? cashAccount!.id : debtorsAccount!.id,
        debit: saleData.totalAmount || 0,
        credit: 0,
        description: isCash ? 'Cash received' : `Amount receivable from ${saleData.partyName}`,
      })

      // Debit: Discount Allowed (if invoice-level discount applied)
      if (saleDiscountAmount > 0.01) {
        // v6.30.2: find or create the Discount Allowed (40150) account
        let discountAccount = findAccount('40150')
        if (!discountAccount) {
          discountAccount = await db.account.create({ data: { accountCode: '40150', name: 'Discount Allowed', type: 'Expense', tenantId } })
        }
        lines.push({
          accountId: discountAccount.id,
          debit: saleDiscountAmount,
          credit: 0,
          description: `Invoice-level discount on ${saleData.invoiceNumber || ''}`,
        })
      }

      // Credit: Sales Revenue
      lines.push({
        accountId: salesAccount!.id,
        debit: 0,
        credit: saleData.subtotal || 0,
        description: `Sale ${saleData.invoiceNumber || ''}`,
      })

      // Credit: GST Payable (if GST > 0)
      if (saleData.gstAmount > 0) {
        lines.push({
          accountId: gstPayableAccount!.id,
          debit: 0,
          credit: saleData.gstAmount,
          description: `GST on sale ${saleData.invoiceNumber || ''}`,
        })
      }

      const entry = await db.journalEntry.create({
        data: {
          entryDate: new Date(saleData.date),
          reference: saleData.invoiceNumber || null,
          description: `Sale invoice ${saleData.invoiceNumber || ''} to ${saleData.partyName}`,
          sourceType: 'SALE',
          sourceId: saleId,
          isPosted: true,
          tenantId,
          createdBy: saleData.createdBy || null,
          lines: { create: lines }
        },
        include: { lines: { include: { account: true } } }
      })

      return NextResponse.json({ entry })
    }

    if (action === 'auto-post-purchase') {
      // Auto-generate journal entry when a purchase is created
      const { purchaseId, purchaseData } = body
      if (!purchaseId || !purchaseData) {
        return NextResponse.json({ error: 'Purchase ID and data required' }, { status: 400 })
      }

      const existing = await db.journalEntry.findFirst({
        where: { sourceType: 'PURCHASE', sourceId: purchaseId, tenantId }
      })
      if (existing) {
        return NextResponse.json({ entry: existing, message: 'Journal entry already exists for this purchase' })
      }

      const accounts = await db.account.findMany({ where: { tenantId } })
      const findAccount = (code: string) => accounts.find(a => a.accountCode === code)

      let creditorsAccount = findAccount('20100')
      let cashAccount = findAccount('10100')
      let purchaseAccount = findAccount('50200')
      let gstInputAccount = findAccount('50600')

      if (!creditorsAccount) {
        creditorsAccount = await db.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId } })
      }
      if (!cashAccount) {
        cashAccount = await db.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId } })
      }
      if (!purchaseAccount) {
        purchaseAccount = await db.account.create({ data: { accountCode: '50200', name: 'Purchase Expenses', type: 'Expense', tenantId } })
      }
      if (!gstInputAccount) {
        // v6.29.2: GST Input Credit is a recoverable asset (money owed by the
        // government), NOT an expense. Matches src/app/api/purchases/route.ts
        // and src/lib/gl-posting.ts. Previous type:'Expense' created a CoA
        // inconsistency that inflated the P&L expense total.
        gstInputAccount = await db.account.create({ data: { accountCode: '50600', name: 'GST Input Credit', type: 'Asset', tenantId } })
      }

      const isCash = (purchaseData.partyName || '').trim().toLowerCase() === 'cash'
      const lines: { accountId: string; debit: number; credit: number; description: string }[] = []

      // Debit: Purchase Expenses
      lines.push({
        accountId: purchaseAccount!.id,
        debit: purchaseData.subtotal || 0,
        credit: 0,
        description: `Purchase ${purchaseData.invoiceNumber || ''}`,
      })

      // Debit: GST Input Credit (if GST > 0)
      if (purchaseData.gstAmount > 0) {
        lines.push({
          accountId: gstInputAccount!.id,
          debit: purchaseData.gstAmount,
          credit: 0,
          description: `GST on purchase ${purchaseData.invoiceNumber || ''}`,
        })
      }

      // Credit: Cash or Creditors
      lines.push({
        accountId: isCash ? cashAccount!.id : creditorsAccount!.id,
        debit: 0,
        credit: purchaseData.totalAmount || 0,
        description: isCash ? 'Cash paid' : `Amount payable to ${purchaseData.partyName}`,
      })

      const entry = await db.journalEntry.create({
        data: {
          entryDate: new Date(purchaseData.date),
          reference: purchaseData.invoiceNumber || null,
          description: `Purchase invoice ${purchaseData.invoiceNumber || ''} from ${purchaseData.partyName}`,
          sourceType: 'PURCHASE',
          sourceId: purchaseId,
          isPosted: true,
          tenantId,
          createdBy: purchaseData.createdBy || null,
          lines: { create: lines }
        },
        include: { lines: { include: { account: true } } }
      })

      return NextResponse.json({ entry })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: unknown) {
    console.error('Journal entries error:', error)
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({
        error: 'The journal entry changed during reversal. Refresh and retry; no duplicate reversal was posted.',
        code: 'JOURNAL_REVERSAL_CONFLICT',
      }, { status: 409 })
    }
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
