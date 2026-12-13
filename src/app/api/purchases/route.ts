import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { roundTo2, isInterStateSupply, splitGSTAmount } from '@/lib/gst-utils'
import { getPurchaseLineUnitCost } from '@/lib/purchase-inventory-cost'
import { assertJEBalance } from '@/lib/je-balance'
import { findInvalidStockTrackedLines } from '@/lib/stock-line-validation'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
// v4.155: Auto Excel backup after every purchase create/update/delete
import { triggerAutoBackup } from '@/lib/auto-backup'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // Validate tenant exists for write operations
    if (['create', 'update', 'delete'].includes(action)) {
      if (!tenantId) {
        return NextResponse.json({ error: 'No business selected. Please refresh the page and log in again.' }, { status: 400 })
      }
      const tenantExists = await db.tenant.findUnique({ where: { id: tenantId } })
      if (!tenantExists) {
        return NextResponse.json({ error: 'Your session business no longer exists. Please log out and log in again.' }, { status: 401 })
      }
    }

    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Sanitize numeric fields to prevent NaN/Infinity crashing Prisma
      const sanitize = (v: unknown, fallback = 0): number => {
        const n = typeof v === 'number' ? v : Number(v)
        return Number.isFinite(n) ? n : fallback
      }
      const data = { ...body.data, tenantId }
      // BUG FIX: Round all monetary values to 2 decimal places
      data.subtotal = roundTo2(sanitize(data.subtotal))
      data.gstAmount = roundTo2(sanitize(data.gstAmount))
      data.totalAmount = roundTo2(sanitize(data.totalAmount))
      data.amountPaid = roundTo2(sanitize(data.amountPaid))

      // v4.125: Anti-Negative Value Validation — purchases can NEVER be negative
      const negFields: string[] = []
      if (data.subtotal < 0) negFields.push('subtotal')
      if (data.gstAmount < 0) negFields.push('gstAmount')
      if (data.totalAmount < 0) negFields.push('totalAmount')
      if (data.amountPaid < 0) negFields.push('amountPaid')
      let purItems: any[] = []
      try {
        const parsedItems = typeof data.items === 'string'
          ? JSON.parse(data.items || '[]')
          : data.items
        if (parsedItems !== undefined && parsedItems !== null && !Array.isArray(parsedItems)) {
          return NextResponse.json({
            error: 'Purchase items must be provided as a list.',
            code: 'INVALID_PURCHASE_ITEMS',
          }, { status: 422 })
        }
        purItems = Array.isArray(parsedItems) ? parsedItems : []
        // Prisma stores Purchase.items as a string. Normalize both accepted
        // request shapes once so persistence and inventory use the same rows.
        data.items = JSON.stringify(purItems)
      } catch {
        return NextResponse.json({
          error: 'Purchase items contain invalid JSON.',
          code: 'INVALID_PURCHASE_ITEMS',
        }, { status: 422 })
      }
      const invalidNumericFields: string[] = []
      for (let i = 0; i < purItems.length; i++) {
        const item = purItems[i]
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return NextResponse.json({
            error: `Purchase item at row ${i + 1} must be an object.`,
            code: 'INVALID_PURCHASE_ITEM',
          }, { status: 422 })
        }
        for (const field of ['qty', 'rate', 'discount', 'amount', 'total'] as const) {
          const raw = item[field]
          if (raw === undefined || raw === null || raw === '') continue
          const numeric = typeof raw === 'number' ? raw : Number(raw)
          if (!Number.isFinite(numeric)) invalidNumericFields.push(`item[${i}].${field}`)
          else item[field] = numeric
        }
        if (item.qty !== undefined && item.qty < 0) negFields.push(`item[${i}].qty`)
        if (item.rate !== undefined && item.rate < 0) negFields.push(`item[${i}].rate`)
        if (item.discount !== undefined && item.discount < 0) negFields.push(`item[${i}].discount`)
        if (item.amount !== undefined && item.amount < 0) negFields.push(`item[${i}].amount`)
        if (item.total !== undefined && item.total < 0) negFields.push(`item[${i}].total`)
      }
      if (invalidNumericFields.length > 0) {
        return NextResponse.json({
          error: `Purchase item numeric fields must contain valid finite numbers: ${invalidNumericFields.join(', ')}.`,
          fields: invalidNumericFields,
          code: 'INVALID_PURCHASE_ITEM_NUMBER',
        }, { status: 422 })
      }
      if (negFields.length > 0) {
        return NextResponse.json({
          error: `Negative values are not allowed in purchases. Fields: ${negFields.join(', ')}. Use a Debit Note to reverse a purchase instead of negative values.`,
          fields: negFields,
          code: 'NEGATIVE_VALUE_NOT_ALLOWED',
        }, { status: 422 })
      }
      const invalidStockLines = findInvalidStockTrackedLines(purItems)
      if (invalidStockLines.length > 0) {
        return NextResponse.json({
          error: `Stock-tracked purchase lines require an item name and a positive quantity. Invalid rows: ${invalidStockLines.map(line => line.row).join(', ')}.`,
          fields: invalidStockLines,
          code: 'INVALID_PURCHASE_STOCK_QUANTITY',
        }, { status: 422 })
      }
      // Ensure empty strings for optional fields become null
      data.partyAddress = data.partyAddress || null
      data.partyGst = data.partyGst || null
      data.notes = data.notes || null
      data.invoiceFile = data.invoiceFile || null
      data.createdBy = data.createdBy || null
      // Validate date
      if (!data.date || isNaN(new Date(data.date).getTime())) {
        return NextResponse.json({ error: 'Invalid date provided' }, { status: 400 })
      }
      data.date = new Date(data.date)

      // The GL debits subtotal + recoverable GST and credits the full invoice
      // through Cash + Accounts Payable. Refuse inconsistent client totals and
      // persist the canonical rounded sum so every downstream ledger agrees.
      const expectedTotalAmount = roundTo2(data.subtotal + data.gstAmount)
      const totalAmountDifference = roundTo2(data.totalAmount - expectedTotalAmount)
      if (Math.abs(totalAmountDifference) > 0.01) {
        return NextResponse.json({
          error: 'Purchase total must equal subtotal plus GST. Review the invoice amounts and try again.',
          code: 'PURCHASE_TOTAL_MISMATCH',
          expectedTotal: expectedTotalAmount,
          receivedTotal: data.totalAmount,
        }, { status: 422 })
      }
      data.totalAmount = expectedTotalAmount

      // Purchases persist only canonical payment states. PENDING is accepted as
      // a UI alias for UNPAID, then the status is derived from the actual payment.
      const isCashPurchase = (data.partyName || '').trim().toLowerCase() === 'cash'
      const requestedPaymentStatus = String(data.paymentStatus ?? 'UNPAID').trim().toUpperCase()
      const normalizedRequestedStatus = requestedPaymentStatus === 'PENDING' ? 'UNPAID' : requestedPaymentStatus
      if (!['UNPAID', 'PARTIAL', 'PAID'].includes(normalizedRequestedStatus)) {
        return NextResponse.json({
          error: 'Invalid purchase payment status.',
          code: 'INVALID_PURCHASE_PAYMENT_STATUS',
        }, { status: 422 })
      }

      if (isCashPurchase || normalizedRequestedStatus === 'PAID') {
        data.paymentStatus = 'PAID'
        data.amountPaid = data.totalAmount
      } else {
        const effectiveAmountPaid = roundTo2(data.amountPaid)
        if (effectiveAmountPaid < 0 || effectiveAmountPaid > data.totalAmount) {
          return NextResponse.json({
            error: 'Amount paid must be between zero and the purchase total.',
            code: 'INVALID_PURCHASE_AMOUNT_PAID',
          }, { status: 422 })
        }
        data.amountPaid = effectiveAmountPaid
        data.paymentStatus = effectiveAmountPaid <= 0.01
          ? 'UNPAID'
          : (data.totalAmount > 0 && effectiveAmountPaid >= data.totalAmount - 0.01 ? 'PAID' : 'PARTIAL')
        if (data.paymentStatus === 'PAID') data.amountPaid = data.totalAmount
      }

      const { purchase, inventoryUpdates } = await db.$transaction(async (tx) => {
        const purchase = await tx.purchase.create({ data })

      // Atomic create: purchase, stock, accounting, payables, payment and audit writes commit together.
      const recordWarning = (step: string, err: unknown): never => {
        const msg = err instanceof Error ? err.message : String(err)
        throw new Error(`[PURCHASE-INTEGRITY] ${step} failed for ${purchase.invoiceNumber}: ${msg}`, { cause: err })
      }

      // ===== AUTO INVENTORY UPDATE: Stock IN on Purchase =====
      const inventoryUpdates: string[] = []
      const items = purItems
        // Load tenant inventory once per purchase, not once per line item.
        // Keep this local snapshot in sync so repeated lines for the same item
        // accumulate stock and newly created items are reused by later lines.
        const allItems = await tx.inventoryItem.findMany({ where: { tenantId, isDeleted: false } })
        for (const item of items) {
          if (!item.name || !item.qty || item.qty <= 0) continue
          // Service lines are expenses, not stock receipts.
          if (item.saleItemType === 'SERVICE') continue

          // Match an exact item name first. HSN is only a fallback because
          // multiple products can legitimately share the same HSN classification.
          const normalizedItemName = String(item.name).trim().toLowerCase()
          const exactNameMatch = allItems.find(i => i.name.trim().toLowerCase() === normalizedItemName)
          const hsnMatches = item.hsn ? allItems.filter(i => i.hsnCode === item.hsn) : []
          const existingItem = exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)

          if (existingItem) {
            if (existingItem.itemType === 'SERVICE') continue
            // Use moving weighted-average cost. A new receipt must not reprice
            // the entire pre-existing balance at the latest supplier rate.
            const receivedQuantity = Number(item.qty || 0)
            const unitRate = item.rate === undefined || item.rate === null || item.rate === ''
              ? existingItem.purchasePrice
              : Number(item.rate)
            const receivedUnitCost = getPurchaseLineUnitCost(receivedQuantity, unitRate, Number(item.discount || 0))
            if (!Number.isFinite(receivedQuantity) || receivedQuantity <= 0 ||
                !Number.isFinite(receivedUnitCost) || receivedUnitCost < 0) {
              throw new Error(`PURCHASE_INVALID_INVENTORY_COST: ${item.name}`)
            }
            const newStock = existingItem.currentStock + receivedQuantity
            const purchasePrice = newStock > 0
              ? roundTo2(((existingItem.currentStock * existingItem.purchasePrice) + (receivedQuantity * receivedUnitCost)) / newStock)
              : receivedUnitCost
            // Optimistic stock guard: a concurrent inventory write invalidates
            // this snapshot. Abort the whole purchase transaction rather than
            // replacing a newer quantity with a stale calculated value.
            const stockUpdate = await tx.inventoryItem.updateMany({
              where: {
                id: existingItem.id,
                tenantId,
                isDeleted: false,
                currentStock: existingItem.currentStock,
                purchasePrice: existingItem.purchasePrice,
                version: existingItem.version,
              },
              data: {
                currentStock: newStock,
                value: roundTo2(newStock * purchasePrice),
                purchasePrice: purchasePrice,
                version: { increment: 1 },
                ...(item.category && !existingItem.category ? { category: item.category } : {}),
                ...(item.hsn && !existingItem.hsnCode ? { hsnCode: item.hsn } : {}),
                ...(item.unit && existingItem.unit === 'PCS' && item.unit !== 'PCS' ? { unit: item.unit } : {}),
                ...(item.mrp && (!existingItem.mrp || existingItem.mrp === 0) ? { mrp: item.mrp } : {}),
              }
            })
            if (stockUpdate.count !== 1) {
              throw new Error(`PURCHASE_STOCK_CONFLICT: "${item.name}" changed during purchase. Refresh and retry.`)
            }
            // Reflect this line's values for duplicate lines in the same purchase.
            existingItem.currentStock = newStock
            existingItem.value = roundTo2(newStock * purchasePrice)
            existingItem.purchasePrice = purchasePrice
            existingItem.version += 1
            if (item.category && !existingItem.category) existingItem.category = item.category
            if (item.hsn && !existingItem.hsnCode) existingItem.hsnCode = item.hsn
            if (item.unit && existingItem.unit === 'PCS' && item.unit !== 'PCS') existingItem.unit = item.unit
            if (item.mrp && (!existingItem.mrp || existingItem.mrp === 0)) existingItem.mrp = item.mrp
            inventoryUpdates.push(`${item.name}: +${item.qty} ${item.unit || 'PCS'} (stock now ${newStock})`)
          } else {
            // Create new inventory item from purchase line item
            const purchasePrice = roundTo2(getPurchaseLineUnitCost(Number(item.qty), Number(item.rate || 0), Number(item.discount || 0)))
            const createdItem = await tx.inventoryItem.create({
              data: {
                tenantId,
                name: item.name,
                category: item.category || null,
                hsnCode: item.hsn || null,
                unit: item.unit || 'PCS',
                itemType: 'RAW_MATERIAL',
                purchasePrice: purchasePrice,
                salePrice: 0,
                mrp: item.mrp || null,
                openingStock: 0,
                currentStock: item.qty || 0,
                minStock: 0,
                gstRate: item.taxes && item.taxes.length > 0 ? item.taxes[0].percent : 0,
                // BUG FIX: Inventory value = qty * purchasePrice (excluding GST, since Input Credit is claimed)
                value: roundTo2((item.qty || 0) * purchasePrice),
              }
            })
            allItems.push(createdItem)
            inventoryUpdates.push(`${item.name}: created with ${item.qty} ${item.unit || 'PCS'}`)
          }
        }

      // ===== AUTO PAYABLES UPDATE =====
      // Supplier balances are financial records. Any failed creditor/party
      // synchronization must abort the enclosing purchase transaction.
      if (!isCashPurchase && data.paymentStatus !== 'PAID') {
        const amountDue = roundTo2(data.totalAmount - (data.amountPaid || 0))
        if (amountDue > 0) {
          const existingCreditor = await tx.creditor.findFirst({
            where: { name: data.partyName, tenantId }
          })
          if (existingCreditor) {
            const creditorUpdate = await tx.creditor.updateMany({
              where: { id: existingCreditor.id, tenantId: access.tenantId, isDeleted: false },
              data: {
                currentBalance: { increment: amountDue },
                address: data.partyAddress || undefined,
                gstNumber: data.partyGst || undefined,
              }
            })
            if (creditorUpdate.count !== 1) {
              throw new Error('PURCHASE_LEDGER_CONFLICT: Supplier creditor changed during transaction')
            }
          } else {
            await tx.creditor.create({
              data: {
                name: data.partyName,
                address: data.partyAddress || null,
                gstNumber: data.partyGst || null,
                openingBalance: 0,
                currentBalance: amountDue,
                tenantId,
              }
            })
          }
          const existingParty = await tx.party.findFirst({
            where: { name: data.partyName, tenantId }
          })
          if (existingParty) {
            const partyUpdate = await tx.party.updateMany({
              where: { id: existingParty.id, tenantId: access.tenantId, isDeleted: false },
              data: { currentBalance: { increment: amountDue } }
            })
            if (partyUpdate.count !== 1) {
              throw new Error('PURCHASE_LEDGER_CONFLICT: Supplier party changed during transaction')
            }
          }
        }
      }

      // ===== AUTO PARTY GET-OR-CREATE =====
      if (!isCashPurchase) {
        const existingParty = await tx.party.findFirst({
          where: { name: data.partyName, tenantId }
        })
        if (!existingParty) {
          await tx.party.create({
            data: {
              name: data.partyName,
              address: data.partyAddress || null,
              gstNumber: data.partyGst || null,
              type: 'SUPPLIER',
              currentBalance: data.paymentStatus !== 'PAID' ? roundTo2(data.totalAmount - (data.amountPaid || 0)) : 0,
              tenantId,
            }
          })
        }
      }

      // ===== AUTO-POST JOURNAL ENTRY (Double-Entry) =====
      {
        const accounts = await tx.account.findMany({ where: { tenantId } })
        const findAccount = (code: string) => accounts.find(a => a.accountCode === code)

        // v6.28.6: Removed `if (accounts.length > 0)` guard — always post JE.
        {
          let creditorsAccount = findAccount('20100')
          let cashAccount = findAccount('10100')
          let purchaseAccount = findAccount('50200')

          // BUG FIX: GST Input Credit should be an ASSET (not Expense)
          // GST Input Credit is money recoverable from the government, hence an asset
          // Split into CGST Input, SGST Input, IGST Input for proper GST accounting
          let cgstInputAccount = findAccount('10601')
          let sgstInputAccount = findAccount('10602')
          let igstInputAccount = findAccount('10603')
          // Keep old single account for backward compatibility
          let gstInputAccount = findAccount('50600')

          if (!creditorsAccount) creditorsAccount = await tx.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId } })
          if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId } })
          if (!purchaseAccount) purchaseAccount = await tx.account.create({ data: { accountCode: '50200', name: 'Purchase Expenses', type: 'Expense', tenantId } })

          // BUG FIX: Create split GST Input accounts as Assets
          if (!cgstInputAccount) cgstInputAccount = await tx.account.create({ data: { accountCode: '10601', name: 'CGST Input Credit', type: 'Asset', tenantId } })
          if (!sgstInputAccount) sgstInputAccount = await tx.account.create({ data: { accountCode: '10602', name: 'SGST Input Credit', type: 'Asset', tenantId } })
          if (!igstInputAccount) igstInputAccount = await tx.account.create({ data: { accountCode: '10603', name: 'IGST Input Credit', type: 'Asset', tenantId } })
          // Create old single account for fallback (but with correct type: Asset)
          if (!gstInputAccount) gstInputAccount = await tx.account.create({ data: { accountCode: '50600', name: 'GST Input Credit', type: 'Asset', tenantId } })

          const isCashPurchase = (data.partyName || '').trim().toLowerCase() === 'cash'
          const jeLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = []

          // Debit: Purchase Expenses (excluding GST)
          jeLines.push({ accountId: purchaseAccount!.id, debit: purchase.subtotal, credit: 0, description: `Purchase ${purchase.invoiceNumber}` })

          // BUG FIX: Debit GST Input Credit with proper CGST/SGST/IGST split
          // Determine if purchase is intra-state or inter-state based on GSTINs
          if (purchase.gstAmount > 0) {
            const tenant = await tx.tenant.findUnique({ where: { id: tenantId } })
            const tenantGstin = tenant?.gstNumber || ''
            const partyGst = purchase.partyGst || ''

            if (tenantGstin && partyGst) {
              // For purchases, the supplier is the party and the buyer is the tenant
              const interState = isInterStateSupply(partyGst, tenantGstin)
              const { cgst, sgst, igst } = splitGSTAmount(purchase.gstAmount, interState)

              if (interState) {
                // Inter-state: full IGST as Input Credit
                if (igst > 0) {
                  jeLines.push({ accountId: igstInputAccount!.id, debit: roundTo2(igst), credit: 0, description: `IGST on purchase ${purchase.invoiceNumber}` })
                }
              } else {
                // Intra-state: CGST Input + SGST Input
                if (cgst > 0) {
                  jeLines.push({ accountId: cgstInputAccount!.id, debit: roundTo2(cgst), credit: 0, description: `CGST on purchase ${purchase.invoiceNumber}` })
                }
                if (sgst > 0) {
                  jeLines.push({ accountId: sgstInputAccount!.id, debit: roundTo2(sgst), credit: 0, description: `SGST on purchase ${purchase.invoiceNumber}` })
                }
              }
            } else {
              // BUG FIX: If GSTINs are not available, cannot determine intra/inter-state
              // Fall back to single GST Input Credit account
              jeLines.push({ accountId: gstInputAccount!.id, debit: roundTo2(purchase.gstAmount), credit: 0, description: `GST on purchase ${purchase.invoiceNumber} (unable to determine CGST/SGST/IGST split — GSTINs missing)` })
            }
          }

          // Credit: Cash (for amountPaid) + Creditors (for remainder) — v4.159 partial payment split
          const amountPaid = roundTo2(data.amountPaid || 0)
          const amountDue = roundTo2(purchase.totalAmount - amountPaid)
          if (isCashPurchase || amountPaid > 0) {
            // Cr Cash for the paid portion
            jeLines.push({ accountId: cashAccount!.id, debit: 0, credit: amountPaid, description: `Cash paid for ${purchase.invoiceNumber}` })
          }
          if (!isCashPurchase && amountDue > 0) {
            // Cr Creditors for the unpaid portion
            jeLines.push({ accountId: creditorsAccount!.id, debit: 0, credit: amountDue, description: `Payable to ${purchase.partyName} for ${purchase.invoiceNumber}` })
          }

          assertJEBalance(jeLines, `Purchase CREATE ${purchase.invoiceNumber}`)

          await tx.journalEntry.create({
            data: {
              entryDate: purchase.date,
              reference: purchase.invoiceNumber,
              description: `Purchase invoice ${purchase.invoiceNumber} from ${purchase.partyName}`,
              sourceType: 'PURCHASE',
              sourceId: purchase.id,
              isPosted: true,
              tenantId,
              createdBy: data.createdBy || null,
              lines: { create: jeLines }
            }
          })
        }
      }

      // v4.159: Create Payment record if amountPaid > 0 (was missing — broke cash flow tracking)
      if (data.amountPaid && data.amountPaid > 0) {
        await tx.payment.create({
          data: {
            date: purchase.date,
            partyName: purchase.partyName,
            amount: roundTo2(data.amountPaid),
            paymentMode: data.paymentMode || 'BANK',
            reference: purchase.invoiceNumber,
            notes: `Payment for purchase ${purchase.invoiceNumber}`,
            tenantId,
          },
        })
      }

      // Audit log participates in the same transaction; failure rolls back all purchase side effects.
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'CREATE',
          entityType: 'Purchase',
          entityId: purchase.id,
          entityName: purchase.invoiceNumber,
          changes: JSON.stringify({
            partyName: purchase.partyName,
            totalAmount: purchase.totalAmount,
            paymentStatus: purchase.paymentStatus,
          }),
        },
      })

      return { purchase, inventoryUpdates }
      })
      // Trigger external backup only after the transaction commits.
      triggerAutoBackup(tenantId, 'purchase:create')
      return NextResponse.json({ purchase, inventoryUpdates })
    }

    if (action === 'update') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id, data } = body

      // Get old purchase to reverse changes
      const oldPurchase = await db.purchase.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
      if (!oldPurchase) {
        return NextResponse.json({ error: 'Purchase not found' }, { status: 404 })
      }

      // BUG FIX: Round monetary values in update
      const sanitize = (v: unknown, fallback = 0): number => {
        const n = typeof v === 'number' ? v : Number(v)
        return Number.isFinite(n) ? n : fallback
      }
      if (data.amountPaid !== undefined) data.amountPaid = roundTo2(sanitize(data.amountPaid))
      if (data.subtotal !== undefined) data.subtotal = roundTo2(sanitize(data.subtotal))
      if (data.gstAmount !== undefined) data.gstAmount = roundTo2(sanitize(data.gstAmount))
      if (data.totalAmount !== undefined) data.totalAmount = roundTo2(sanitize(data.totalAmount))

      // Purchases are posted as Dr subtotal + GST = Cr total. Validate the
      // effective values even for metadata-only edits because this route reverses
      // and reposts the purchase journal entry on every update.
      const effectiveSubtotal = roundTo2(sanitize(data.subtotal ?? oldPurchase.subtotal))
      const effectiveGstAmount = roundTo2(sanitize(data.gstAmount ?? oldPurchase.gstAmount))
      const suppliedTotalAmount = roundTo2(sanitize(data.totalAmount ?? oldPurchase.totalAmount))
      const expectedTotalAmount = roundTo2(effectiveSubtotal + effectiveGstAmount)
      if (effectiveSubtotal < 0 || effectiveGstAmount < 0) {
        return NextResponse.json({
          error: 'Purchase subtotal and GST cannot be negative.',
          code: 'INVALID_PURCHASE_TOTAL_COMPONENT',
        }, { status: 422 })
      }
      const totalAmountDifference = roundTo2(suppliedTotalAmount - expectedTotalAmount)
      if (Math.abs(totalAmountDifference) > 0.01) {
        return NextResponse.json({
          error: 'Purchase total must equal subtotal plus GST before this purchase can be updated. Reconcile the invoice amounts first.',
          code: 'PURCHASE_TOTAL_MISMATCH',
          expectedTotal: expectedTotalAmount,
          receivedTotal: suppliedTotalAmount,
        }, { status: 422 })
      }
      data.totalAmount = expectedTotalAmount

      // Keep payment status and amount paid coherent on every update, including
      // edits that change only the supplier, invoice total, or payment status.
      const partyName = String(data.partyName ?? oldPurchase.partyName).trim()
      const isCashPurchase = partyName.toLowerCase() === 'cash'
      const effectiveTotalAmount = expectedTotalAmount
      const requestedPaymentStatus = String(data.paymentStatus ?? oldPurchase.paymentStatus ?? 'UNPAID').trim().toUpperCase()
      if (!['UNPAID', 'PENDING', 'PARTIAL', 'PAID'].includes(requestedPaymentStatus)) {
        return NextResponse.json({ error: 'Invalid purchase payment status.', code: 'INVALID_PURCHASE_PAYMENT_STATUS' }, { status: 422 })
      }
      if (effectiveTotalAmount < 0) {
        return NextResponse.json({ error: 'Purchase total cannot be negative.', code: 'INVALID_PURCHASE_TOTAL' }, { status: 422 })
      }

      if (isCashPurchase || requestedPaymentStatus === 'PAID') {
        data.paymentStatus = 'PAID'
        data.amountPaid = effectiveTotalAmount
      } else {
        const effectiveAmountPaid = roundTo2(sanitize(data.amountPaid ?? oldPurchase.amountPaid))
        if (effectiveAmountPaid < 0 || effectiveAmountPaid > effectiveTotalAmount) {
          return NextResponse.json({
            error: 'Amount paid must be between zero and the purchase total.',
            code: 'INVALID_PURCHASE_AMOUNT_PAID',
          }, { status: 422 })
        }
        data.amountPaid = effectiveAmountPaid
        data.paymentStatus = effectiveAmountPaid <= 0.01
          ? 'UNPAID'
          : (effectiveTotalAmount > 0 && effectiveAmountPaid >= effectiveTotalAmount - 0.01 ? 'PAID' : 'PARTIAL')
        if (data.paymentStatus === 'PAID') data.amountPaid = effectiveTotalAmount
      }

      // Validate replacement purchase lines before reversing or reposting any side effects.
      if (data.items !== undefined) {
        let parsedItems: unknown
        try {
          parsedItems = typeof data.items === 'string' ? JSON.parse(data.items) : data.items
        } catch {
          return NextResponse.json({ error: 'Purchase items must contain valid JSON.', code: 'INVALID_PURCHASE_ITEMS' }, { status: 422 })
        }
        if (!Array.isArray(parsedItems)) {
          return NextResponse.json({ error: 'Purchase items must be an array.', code: 'INVALID_PURCHASE_ITEMS' }, { status: 422 })
        }
        for (let index = 0; index < parsedItems.length; index++) {
          const item = parsedItems[index]
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return NextResponse.json({ error: `Invalid purchase item at row ${index + 1}.`, code: 'INVALID_PURCHASE_ITEM', index }, { status: 422 })
          }
        }
        const invalidStockLines = findInvalidStockTrackedLines(parsedItems)
        if (invalidStockLines.length > 0) {
          return NextResponse.json({
            error: `Stock-tracked purchase lines require an item name and a positive quantity. Invalid rows: ${invalidStockLines.map(line => line.row).join(', ')}.`,
            fields: invalidStockLines,
            code: 'INVALID_PURCHASE_STOCK_QUANTITY',
          }, { status: 422 })
        }
        data.items = JSON.stringify(parsedItems)
      }

      let updateResult: { purchase: any; inventoryUpdates: string[] }
      try {
        updateResult = await db.$transaction(async (tx) => {
        const purchase = await tx.purchase.update({ where: { id, tenantId: access.tenantId, isDeleted: false }, data })

      // v6.29.9: partial-failure tracking (same pattern as create flow above).
      // Update reverses old inventory/payables/JE and reapplies new ones —
      // any of these failing silently leaves the books inconsistent.
      const recordWarning = (step: string, err: unknown): never => {
        const msg = err instanceof Error ? err.message : String(err)
        throw new Error(`[PURCHASE-INTEGRITY] purchase update ${purchase.invoiceNumber} (${purchase.id}) ${step} failed: ${msg}`, { cause: err })
      }

      // Compare only inventory-affecting fields. The editor submits all purchase lines
      // on every save, so comparing the raw JSON would reprocess unchanged items and
      // block harmless metadata edits after some purchased units have been consumed.
      const parsePurchaseItems = (raw: unknown): any[] => {
        const parsed = Array.isArray(raw) ? raw : JSON.parse(String(raw || '[]'))
        if (!Array.isArray(parsed)) throw new Error('PURCHASE_UPDATE_INVALID_ITEMS')
        return parsed
      }
      if (Array.isArray(data.items)) data.items = JSON.stringify(data.items)
      // Compare every field that affects physical stock or its moving-average
      // valuation. Keep both snapshots structurally identical: discount changes
      // alter received unit cost, while saleItemType changes goods/service handling.
      const inventoryItemsChanged = data.items !== undefined
        && JSON.stringify(parsePurchaseItems(oldPurchase.items).map((item) => ({
          name: String(item?.name || '').trim().toLowerCase(),
          qty: roundTo2(sanitize(item?.qty)),
          rate: roundTo2(sanitize(item?.rate)),
          discount: roundTo2(sanitize(item?.discount)),
          saleItemType: String(item?.saleItemType || '').trim().toUpperCase(),
          hsn: String(item?.hsn || '').trim(),
          unit: String(item?.unit || 'PCS').trim().toUpperCase(),
        }))) !== JSON.stringify(parsePurchaseItems(data.items).map((item) => ({
          name: String(item?.name || '').trim().toLowerCase(),
          qty: roundTo2(sanitize(item?.qty)),
          rate: roundTo2(sanitize(item?.rate)),
          discount: roundTo2(sanitize(item?.discount)),
          saleItemType: String(item?.saleItemType || '').trim().toUpperCase(),
          hsn: String(item?.hsn || '').trim(),
          unit: String(item?.unit || 'PCS').trim().toUpperCase(),
        })))
      const inventoryUpdates: string[] = []
      // Reuse one tenant-scoped inventory snapshot for both reversal and re-application.
      // Keep it in sync so duplicate lines and newly created items resolve consistently.
      const updateInventoryCandidates = await tx.inventoryItem.findMany({
        where: { tenantId: access.tenantId, isDeleted: false },
      })
      const findPurchaseInventoryItem = (item: any) => {
        const normalizedItemName = String(item.name || '').trim().toLowerCase()
        const exactNameMatch = updateInventoryCandidates.find((row) => row.name.trim().toLowerCase() === normalizedItemName)
        if (exactNameMatch) return exactNameMatch
        const hsnMatches = item.hsn ? updateInventoryCandidates.filter((row) => row.hsnCode === item.hsn) : []
        return hsnMatches.length === 1 ? hsnMatches[0] : undefined
      }
      if (oldPurchase && inventoryItemsChanged) {
          const oldItems = parsePurchaseItems(oldPurchase.items)
          for (const item of oldItems) {
            if (!item.name || !item.qty || item.qty <= 0 || item.saleItemType === 'SERVICE') continue
            const quantity = Number(item.qty)
            if (!Number.isFinite(quantity) || quantity <= 0) {
              throw new Error(`PURCHASE_UPDATE_INVALID_QUANTITY: ${item.name}`)
            }
            const existingItem = findPurchaseInventoryItem(item)
            if (!existingItem) {
              throw new Error(`PURCHASE_UPDATE_INVENTORY_MISSING: ${item.name}`)
            }
            if (existingItem.itemType === 'SERVICE') continue
            const decrement = await tx.inventoryItem.updateMany({
              where: {
                id: existingItem.id,
                tenantId: access.tenantId,
                isDeleted: false,
                currentStock: existingItem.currentStock,
                purchasePrice: existingItem.purchasePrice,
                version: existingItem.version,
              },
              data: { currentStock: { decrement: quantity }, version: { increment: 1 } },
            })
            if (decrement.count !== 1) {
              throw new Error(`PURCHASE_UPDATE_STOCK_CONFLICT: ${item.name}; required ${quantity}; available ${existingItem.currentStock}`)
            }
            existingItem.currentStock -= quantity
            existingItem.version += 1
            const updatedOldItem = await tx.inventoryItem.findFirst({
              where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!updatedOldItem) throw new Error(`PURCHASE_UPDATE_INVENTORY_MISSING: ${item.name}`)
            await tx.inventoryItem.update({
              where: { id: updatedOldItem.id },
              data: { value: roundTo2(updatedOldItem.currentStock * updatedOldItem.purchasePrice) },
            })
          }

          // Apply the replacement purchase items using atomic increments.
          const newItems = parsePurchaseItems(data.items)
          for (const item of newItems) {
            if (!item.name || !item.qty || item.qty <= 0) continue
            const quantity = Number(item.qty)
            if (!Number.isFinite(quantity) || quantity <= 0) {
              throw new Error(`PURCHASE_UPDATE_INVALID_QUANTITY: ${item.name}`)
            }
            const existingItem = findPurchaseInventoryItem(item)
            if (existingItem?.itemType === 'SERVICE') continue
            if (existingItem) {
              // Recalculate moving weighted-average cost from the remaining balance
              // and this replacement receipt; do not overwrite all units at latest rate.
              const unitRate = item.rate === undefined || item.rate === null || item.rate === ''
                ? existingItem.purchasePrice
                : Number(item.rate)
              const receivedUnitCost = getPurchaseLineUnitCost(quantity, unitRate, Number(item.discount || 0))
              if (!Number.isFinite(receivedUnitCost) || receivedUnitCost < 0) {
                throw new Error(`PURCHASE_UPDATE_INVALID_COST: ${item.name}`)
              }
              const newStock = existingItem.currentStock + quantity
              const purchasePrice = newStock > 0
                ? roundTo2(((existingItem.currentStock * existingItem.purchasePrice) + (quantity * receivedUnitCost)) / newStock)
                : receivedUnitCost
              const increment = await tx.inventoryItem.updateMany({
                where: {
                  id: existingItem.id,
                  tenantId: access.tenantId,
                  isDeleted: false,
                  currentStock: existingItem.currentStock,
                  purchasePrice: existingItem.purchasePrice,
                  version: existingItem.version,
                },
                data: {
                  currentStock: { increment: quantity },
                  purchasePrice,
                  value: roundTo2(newStock * purchasePrice),
                  version: { increment: 1 },
                },
              })
              if (increment.count !== 1) throw new Error(`PURCHASE_UPDATE_INVENTORY_MISSING: ${item.name}`)
              existingItem.currentStock = newStock
              existingItem.purchasePrice = purchasePrice
              existingItem.version += 1
              const updatedItem = await tx.inventoryItem.findFirst({
                where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
              })
              if (!updatedItem) throw new Error(`PURCHASE_UPDATE_INVENTORY_MISSING: ${item.name}`)
              inventoryUpdates.push(`${item.name}: stock adjusted to ${updatedItem.currentStock}`)
            } else {
              const purchasePrice = roundTo2(item.rate || 0)
              const createdItem = await tx.inventoryItem.create({
                data: {
                  tenantId: access.tenantId, name: item.name, category: item.category || null,
                  hsnCode: item.hsn || null, unit: item.unit || 'PCS',
                  itemType: 'RAW_MATERIAL',
                  purchasePrice, salePrice: 0, mrp: item.mrp || null,
                  openingStock: 0, currentStock: quantity, minStock: 0,
                  gstRate: item.taxes && item.taxes.length > 0 ? item.taxes[0].percent : 0,
                  value: roundTo2(quantity * purchasePrice),
                },
              })
              updateInventoryCandidates.push(createdItem)
              inventoryUpdates.push(`${item.name}: created with ${quantity} ${item.unit || 'PCS'}`)
            }
          }
      }

      // Reconcile both the creditor sub-ledger and Party ledger atomically.
      // Do not swallow failures here: the purchase, inventory and journal entry
      // must not commit with stale payables.
      const oldIsCash = oldPurchase.partyName.trim().toLowerCase() === 'cash'
      const newIsCash = isCashPurchase

      // Reverse the old purchase's payable from both ledgers.
      if (!oldIsCash) {
        const oldDue = roundTo2(oldPurchase.totalAmount - (oldPurchase.amountPaid || 0))
        if (oldDue > 0) {
          const oldCreditor = await tx.creditor.findFirst({
            where: { name: oldPurchase.partyName, tenantId: access.tenantId, isDeleted: false },
          })
          if (oldCreditor) {
            if ((await tx.creditor.updateMany({
                where: { id: oldCreditor.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { decrement: oldDue } },
              })).count !== 1) {
                throw new Error('PURCHASES_LEDGER_CONFLICT: creditor balance changed during transaction')
              }
          }
          const oldParty = await tx.party.findFirst({
            where: { name: oldPurchase.partyName, tenantId: access.tenantId, isDeleted: false },
          })
          if (oldParty) {
            if ((await tx.party.updateMany({
                where: { id: oldParty.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { decrement: oldDue } },
              })).count !== 1) {
                throw new Error('PURCHASES_LEDGER_CONFLICT: party balance changed during transaction')
              }
          }
        }
      }

      // Apply the updated payable to both ledgers.
      if (!newIsCash) {
        const newDue = roundTo2(purchase.totalAmount - (purchase.amountPaid || 0))
        if (newDue > 0) {
          const creditor = await tx.creditor.findFirst({
            where: { name: purchase.partyName, tenantId: access.tenantId, isDeleted: false },
          })
          if (creditor) {
            if ((await tx.creditor.updateMany({
                where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: newDue } },
              })).count !== 1) {
                throw new Error('PURCHASES_LEDGER_CONFLICT: creditor balance changed during transaction')
              }
          } else {
            await tx.creditor.create({
              data: {
                name: purchase.partyName,
                address: purchase.partyAddress || null,
                gstNumber: purchase.partyGst || null,
                currentBalance: newDue,
                tenantId: access.tenantId,
              },
            })
          }

          const party = await tx.party.findFirst({
            where: { name: purchase.partyName, tenantId: access.tenantId, isDeleted: false },
          })
          if (party) {
            if ((await tx.party.updateMany({
                where: { id: party.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: newDue } },
              })).count !== 1) {
                throw new Error('PURCHASES_LEDGER_CONFLICT: party balance changed during transaction')
              }
          } else {
            await tx.party.create({
              data: {
                name: purchase.partyName,
                address: purchase.partyAddress || null,
                gstNumber: purchase.partyGst || null,
                type: 'SUPPLIER',
                openingBalance: 0,
                currentBalance: newDue,
                tenantId: access.tenantId,
              },
            })
          }
        }
      }

      // v6.28.0: CRITICAL FIX — reverse the original auto-posted Journal Entry
      // and post a new one with the updated purchase amounts. Previously the
      // UPDATE action reversed inventory + creditor balances but left the
      // original JE in the GL forever, so the Trial Balance showed pre-edit
      // amounts while P&L showed post-edit amounts — they could never reconcile.
      // Mirrors the Sale UPDATE pattern and the Purchase DELETE pattern.
      try {
        const originalPurchaseJEs = await tx.journalEntry.findMany({
          where: { sourceType: 'PURCHASE', sourceId: purchase.id, tenantId: access.tenantId },
          include: { lines: true },
        })
        for (const originalPurchaseJE of originalPurchaseJEs) {
          // Prisma descriptions are nullable; normalize them to the balance
          // helper's input type before validating the historical journal entry.
          const originalLines = originalPurchaseJE.lines.map((line: any) => ({
            accountId: line.accountId,
            debit: line.debit,
            credit: line.credit,
            description: line.description ?? undefined,
          }))
          // Refuse to compound historical imbalance. A reversal must itself be balanced.
          assertJEBalance(originalLines, `Purchase UPDATE original JE ${originalPurchaseJE.id}`)
          const reversalLines = originalLines.map((l: any) => ({
            accountId: l.accountId,
            debit: l.credit,
            credit: l.debit,
            description: `Reversal: ${l.description || ''}`,
          }))
          assertJEBalance(reversalLines, `Purchase UPDATE reversal ${originalPurchaseJE.id}`)

          // Step 1: Create a reversing entry (swap debit/credit) for today's date
          await tx.journalEntry.create({
            data: {
              entryDate: new Date(),
              reference: `REVERSAL-${originalPurchaseJE.reference || purchase.id.slice(0, 8)}`,
              description: `Reversal of purchase ${purchase.invoiceNumber} (edited)`,
              sourceType: 'MANUAL',
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: { create: reversalLines },
            },
          })
          const claimed = await tx.journalEntry.updateMany({
            where: { id: originalPurchaseJE.id, sourceType: 'PURCHASE', sourceId: purchase.id, tenantId: access.tenantId },
            data: { sourceType: 'PURCHASE_REVERSED' },
          })
          if (claimed.count !== 1) throw new Error('PURCHASE_JOURNAL_ALREADY_REVERSED')
        }

          // Step 2: Post a new JE with the updated purchase amounts (same logic as CREATE)
          const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
          const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
          let creditorsAccount = findAccount('20100')
          let cashAccount = findAccount('10100')
          let purchaseAccount = findAccount('50200')
          let cgstInputAccount = findAccount('10601')
          let sgstInputAccount = findAccount('10602')
          let igstInputAccount = findAccount('10603')
          let gstInputAccount = findAccount('50600')

          if (!creditorsAccount) creditorsAccount = await tx.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId: access.tenantId } })
          if (!purchaseAccount) purchaseAccount = await tx.account.create({ data: { accountCode: '50200', name: 'Purchase Expenses', type: 'Expense', tenantId: access.tenantId } })
          if (!cgstInputAccount) cgstInputAccount = await tx.account.create({ data: { accountCode: '10601', name: 'CGST Input Credit', type: 'Asset', tenantId: access.tenantId } })
          if (!sgstInputAccount) sgstInputAccount = await tx.account.create({ data: { accountCode: '10602', name: 'SGST Input Credit', type: 'Asset', tenantId: access.tenantId } })
          if (!igstInputAccount) igstInputAccount = await tx.account.create({ data: { accountCode: '10603', name: 'IGST Input Credit', type: 'Asset', tenantId: access.tenantId } })
          if (!gstInputAccount) gstInputAccount = await tx.account.create({ data: { accountCode: '50600', name: 'GST Input Credit', type: 'Asset', tenantId: access.tenantId } })

          const newJELines: Array<{ accountId: string; debit: number; credit: number; description: string }> = []
          const isCashPurchaseUpdated = (purchase.partyName || '').trim().toLowerCase() === 'cash'
          newJELines.push({ accountId: purchaseAccount!.id, debit: purchase.subtotal, credit: 0, description: `Purchase ${purchase.invoiceNumber} (updated)` })

          if (purchase.gstAmount > 0) {
            const tenant = await tx.tenant.findUnique({ where: { id: access.tenantId } })
            const tenantGstin = tenant?.gstNumber || ''
            const partyGst = purchase.partyGst || ''
            if (tenantGstin && partyGst) {
              const interState = isInterStateSupply(partyGst, tenantGstin)
              const { cgst, sgst, igst } = splitGSTAmount(purchase.gstAmount, interState)
              if (interState) {
                if (igst > 0) newJELines.push({ accountId: igstInputAccount!.id, debit: roundTo2(igst), credit: 0, description: `IGST on purchase ${purchase.invoiceNumber}` })
              } else {
                if (cgst > 0) newJELines.push({ accountId: cgstInputAccount!.id, debit: roundTo2(cgst), credit: 0, description: `CGST on purchase ${purchase.invoiceNumber}` })
                if (sgst > 0) newJELines.push({ accountId: sgstInputAccount!.id, debit: roundTo2(sgst), credit: 0, description: `SGST on purchase ${purchase.invoiceNumber}` })
              }
            } else {
              newJELines.push({ accountId: gstInputAccount!.id, debit: roundTo2(purchase.gstAmount), credit: 0, description: `GST on purchase ${purchase.invoiceNumber} (GSTINs missing)` })
            }
          }

          const amountPaidUpdated = roundTo2(purchase.amountPaid || 0)
          const amountDueUpdated = roundTo2(purchase.totalAmount - amountPaidUpdated)
          if (isCashPurchaseUpdated || amountPaidUpdated > 0) {
            newJELines.push({ accountId: cashAccount!.id, debit: 0, credit: amountPaidUpdated, description: `Cash paid for ${purchase.invoiceNumber}` })
          }
          if (!isCashPurchaseUpdated && amountDueUpdated > 0) {
            newJELines.push({ accountId: creditorsAccount!.id, debit: 0, credit: amountDueUpdated, description: `Payable to ${purchase.partyName} for ${purchase.invoiceNumber}` })
          }

          assertJEBalance(newJELines, `Purchase UPDATE ${purchase.invoiceNumber}`)

          await tx.journalEntry.create({
            data: {
              entryDate: purchase.date,
              reference: `${purchase.invoiceNumber}-R`,
              description: `Purchase invoice ${purchase.invoiceNumber} from ${purchase.partyName} (re-posted after edit)`,
              sourceType: 'PURCHASE',
              sourceId: purchase.id,
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: { create: newJELines },
            },
          })
        } catch (jeError) {
          recordWarning('journal-entry', jeError)
          // The purchase and its GL entries must commit or roll back together.
          // Swallowing this error could persist reversed originals without a replacement entry.
          throw jeError
        }

      
      await tx.auditLog.create({
        data: {
          tenantId: access.tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'UPDATE',
          entityType: 'Purchase',
          entityId: purchase.id,
          entityName: purchase.invoiceNumber,
          changes: JSON.stringify({ partyName: purchase.partyName, totalAmount: purchase.totalAmount, paymentStatus: purchase.paymentStatus }),
        },
      })
      return { purchase, inventoryUpdates }
        }, { isolationLevel: 'Serializable' })
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('PURCHASE_UPDATE_STOCK_CONFLICT:') || message.includes('PURCHASE_UPDATE_INVENTORY_MISSING:') || message.includes('PURCHASE_UPDATE_INVALID_QUANTITY:')) {
          return NextResponse.json({ error: message.replace(/^PURCHASE_UPDATE_[A-Z_]+: /, ''), code: 'PURCHASE_UPDATE_STOCK_CONFLICT' }, { status: 409 })
        }
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code === 'P2034') {
          return NextResponse.json({ error: 'Purchase or inventory changed concurrently. Refresh and retry.', code: 'PURCHASE_UPDATE_CONCURRENCY_CONFLICT' }, { status: 409 })
        }
        throw error
      }
      const { purchase, inventoryUpdates } = updateResult

// v4.155: Auto Excel backup after purchase update
      triggerAutoBackup(tenantId, 'purchase:update')
      // v6.29.9: surface partial failures (same pattern as create flow).
      return NextResponse.json({ purchase, inventoryUpdates })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      let result: { success: true } | { notFound: true }
      try {
        result = await db.$transaction(async (tx) => {
          const purchase = await tx.purchase.findFirst({
            where: { id, tenantId: access.tenantId, isDeleted: false },
          })
          if (!purchase) return { notFound: true as const }

          // Use the same name/HSN matching rule as purchase creation, but only
          // within this tenant and against active inventory rows.
          const items = JSON.parse(purchase.items || '[]')
          const inventoryRows = await tx.inventoryItem.findMany({
            where: { tenantId: access.tenantId, isDeleted: false },
          })
          for (const item of items) {
            // Service purchase lines never create stock on purchase creation;
            // deletion must therefore never reverse inventory for them.
            if (String(item?.saleItemType || '').trim().toUpperCase() === 'SERVICE') continue
            const quantity = Number(item?.qty)
            if (!item?.name || !Number.isFinite(quantity) || quantity <= 0) continue
            // Keep deletion aligned with purchase creation: exact name first,
            // then HSN fallback only when no exact name exists.
            const normalizedItemName = String(item.name).trim().toLowerCase()
            const exactNameMatch = inventoryRows.find((row) => row.name.trim().toLowerCase() === normalizedItemName)
            const hsnMatches = item.hsn ? inventoryRows.filter((row) => row.hsnCode === item.hsn) : []
            const inventoryItem = exactNameMatch ?? (hsnMatches.length === 1 ? hsnMatches[0] : undefined)
            if (!inventoryItem) {
              throw new Error(`PURCHASE_DELETE_INVENTORY_MISSING: ${item.name}`)
            }

            // Guard both the snapshot and the available quantity. Matching only the
            // snapshot is not enough: a purchase can be deleted after some units
            // have already been sold, which must never drive stock below zero.
            const decrement = await tx.inventoryItem.updateMany({
              where: {
                id: inventoryItem.id,
                tenantId: access.tenantId,
                isDeleted: false,
                currentStock: { equals: inventoryItem.currentStock, gte: quantity },
                purchasePrice: inventoryItem.purchasePrice,
                version: inventoryItem.version,
              },
              data: { currentStock: { decrement: quantity }, version: { increment: 1 } },
            })
            if (decrement.count !== 1) {
              const latestItem = await tx.inventoryItem.findFirst({
                where: { id: inventoryItem.id, tenantId: access.tenantId, isDeleted: false },
                select: { currentStock: true, version: true },
              })
              if (!latestItem || latestItem.currentStock < quantity) {
                throw new Error(`PURCHASE_DELETE_INSUFFICIENT_STOCK: ${item.name}; required ${quantity}; available ${latestItem?.currentStock ?? 0}`)
              }
              throw new Error(`PURCHASE_DELETE_STOCK_CONFLICT: ${item.name} changed during purchase deletion; refresh and retry`)
            }

            const updatedItem = await tx.inventoryItem.findFirst({
              where: { id: inventoryItem.id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!updatedItem) throw new Error('Inventory item disappeared during purchase deletion')
            await tx.inventoryItem.update({
              where: { id: updatedItem.id },
              data: { value: roundTo2(updatedItem.currentStock * updatedItem.purchasePrice) },
            })
            // Keep the in-memory snapshot aligned for repeated purchase lines
            // that resolve to the same inventory record in this transaction.
            inventoryItem.currentStock = updatedItem.currentStock
            inventoryItem.version = updatedItem.version
          }

          // Reverse both supplier ledgers; omitting either leaves balances wrong.
          const isCash = purchase.partyName.trim().toLowerCase() === 'cash'
          // Reconcile the actual outstanding amount, not a potentially stale
          // paymentStatus label on older purchase records.
          if (!isCash) {
            const due = roundTo2(purchase.totalAmount - (purchase.amountPaid || 0))
            if (due > 0) {
              const creditor = await tx.creditor.findFirst({
                where: { name: purchase.partyName, tenantId: access.tenantId, isDeleted: false },
              })
              if (creditor) {
                const creditorUpdate = await tx.creditor.updateMany({
                  where: { id: creditor.id, tenantId: access.tenantId, isDeleted: false },
                  data: { currentBalance: { decrement: due } },
                })
                if (creditorUpdate.count !== 1) {
                  throw new Error('PURCHASE_DELETE_LEDGER_CONFLICT: Creditor changed during purchase deletion')
                }
              }
              const party = await tx.party.findFirst({
                where: { name: purchase.partyName, tenantId: access.tenantId, isDeleted: false },
              })
              if (party) {
                const partyUpdate = await tx.party.updateMany({
                  where: { id: party.id, tenantId: access.tenantId, isDeleted: false },
                  data: { currentBalance: { decrement: due } },
                })
                if (partyUpdate.count !== 1) {
                  throw new Error('PURCHASE_DELETE_LEDGER_CONFLICT: Party changed during purchase deletion')
                }
              }
            }
          }

          const originalJEs = await tx.journalEntry.findMany({
            where: { sourceType: 'PURCHASE', sourceId: purchase.id, tenantId: access.tenantId },
            include: { lines: true },
          })
          for (const originalJE of originalJEs) {
            // Normalize nullable Prisma descriptions before passing lines to the
            // shared balance validator.
            const originalLines = originalJE.lines.map((line: any) => ({
              accountId: line.accountId,
              debit: line.debit,
              credit: line.credit,
              description: line.description ?? undefined,
            }))
            assertJEBalance(originalLines, `Purchase DELETE original JE ${originalJE.id}`)
            const reversalLines = originalLines.map((line: any) => ({
              accountId: line.accountId,
              debit: line.credit,
              credit: line.debit,
              description: `Reversal: ${line.description || ''}`,
            }))
            assertJEBalance(reversalLines, `Purchase DELETE reversal ${originalJE.id}`)

            await tx.journalEntry.create({
              data: {
                entryDate: new Date(),
                reference: `REVERSAL-${originalJE.reference || purchase.id.slice(0, 8)}`,
                description: `Reversal of purchase ${purchase.invoiceNumber} (deleted)`,
                sourceType: 'MANUAL',
                isPosted: true,
                tenantId: access.tenantId,
                createdBy: access.userId,
                lines: { create: reversalLines },
              },
            })
            const claimed = await tx.journalEntry.updateMany({
              where: { id: originalJE.id, sourceType: 'PURCHASE', sourceId: purchase.id, tenantId: access.tenantId },
              data: { sourceType: 'PURCHASE_REVERSED' },
            })
            if (claimed.count !== 1) throw new Error('PURCHASE_JOURNAL_ALREADY_REVERSED')
          }

          const deleted = await tx.purchase.updateMany({
            where: { id: purchase.id, tenantId: access.tenantId, isDeleted: false },
            data: { isDeleted: true, deletedAt: new Date() },
          })
          if (deleted.count !== 1) throw new Error('Purchase changed concurrently; refresh and retry')

          await tx.auditLog.create({
            data: {
              tenantId: access.tenantId,
              userId: access.userId,
              userName: access.user.name,
              action: 'DELETE',
              entityType: 'Purchase',
              entityId: purchase.id,
              entityName: purchase.invoiceNumber,
              changes: JSON.stringify({ partyName: purchase.partyName, totalAmount: purchase.totalAmount }),
            },
          })
          return { success: true as const }
        }, { isolationLevel: 'Serializable' })
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('PURCHASE_DELETE_LEDGER_CONFLICT:')) {
          return NextResponse.json({
            error: message.replace('PURCHASE_DELETE_LEDGER_CONFLICT: ', ''),
            code: 'PURCHASE_DELETE_LEDGER_CONFLICT',
          }, { status: 409 })
        }
        if (message.includes('PURCHASE_DELETE_INSUFFICIENT_STOCK:') || message.includes('PURCHASE_DELETE_INVENTORY_MISSING:') || message.includes('PURCHASE_DELETE_STOCK_CONFLICT:')) {
          return NextResponse.json({
            error: message.replace(/^PURCHASE_DELETE_(?:INSUFFICIENT_STOCK|INVENTORY_MISSING|STOCK_CONFLICT): /, ''),
            code: message.includes('PURCHASE_DELETE_INVENTORY_MISSING:') ? 'PURCHASE_DELETE_INVENTORY_MISSING' : 'PURCHASE_DELETE_STOCK_CONFLICT',
          }, { status: 409 })
        }
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (code === 'P2034') {
          return NextResponse.json({ error: 'Purchase or inventory changed concurrently. Refresh and retry.', code: 'PURCHASE_DELETE_CONCURRENCY_CONFLICT' }, { status: 409 })
        }
        throw error
      }

      if ('notFound' in result) return NextResponse.json({ error: 'Purchase not found' }, { status: 404 })
      triggerAutoBackup(tenantId, 'purchase:delete')
      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate, search } = body
      const where: Record<string, unknown> = { tenantId, isDeleted: false }
      if (startDate && endDate) {
        where.date = { gte: new Date(startDate), lt: new Date(endDate) }
      }
      if (search) {
        where.OR = [
          { partyName: { contains: search } },
          { invoiceNumber: { contains: search } },
          { notes: { contains: search } },
        ]
      }
      const purchases = await db.purchase.findMany({ where, orderBy: { date: 'desc' } })
      const total = await db.purchase.count({ where })
      return NextResponse.json({ purchases, total })
    }

    if (action === 'stats') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate } = body
      const where: Record<string, unknown> = { tenantId, isDeleted: false }
      if (startDate && endDate) {
        where.date = { gte: new Date(startDate), lt: new Date(endDate) }
      }
      const purchases = await db.purchase.findMany({ where })
      // BUG FIX: Round stats to 2 decimal places
      const totalPurchases = roundTo2(purchases.reduce((sum, p) => sum + p.totalAmount, 0))
      const totalPaid = roundTo2(purchases.reduce((sum, p) => sum + p.amountPaid, 0))
      const totalDue = roundTo2(totalPurchases - totalPaid)
      return NextResponse.json({ totalPurchases, totalPaid, totalDue, count: purchases.length })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: unknown) {
    console.error('Purchases error:', error)
    const message = error instanceof Error ? error.message : 'Internal server error'
    if (message.startsWith('PURCHASE_INVALID_INVENTORY_COST:') || message.startsWith('PURCHASE_UPDATE_INVALID_COST:')) {
      return NextResponse.json({ error: 'Purchase inventory cost must be a finite, non-negative amount.', code: 'INVALID_PURCHASE_INVENTORY_COST' }, { status: 422 })
    }
    if (message.startsWith('PURCHASE_STOCK_CONFLICT:') ||
        message.startsWith('PURCHASE_UPDATE_STOCK_CONFLICT:') ||
        message.startsWith('PURCHASE_UPDATE_INVENTORY_MISSING:')) {
      return NextResponse.json({
        error: message.replace(/^PURCHASE_(?:UPDATE_)?(?:STOCK_CONFLICT|INVENTORY_MISSING):\s*/, ''),
        code: 'PURCHASE_STOCK_CONCURRENCY_CONFLICT',
      }, { status: 409 })
    }
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
    if (code === 'P2034') {
      return NextResponse.json({ error: 'Purchase or inventory changed concurrently. Refresh and retry.', code: 'PURCHASE_STOCK_CONCURRENCY_CONFLICT' }, { status: 409 })
    }
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
