import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { roundTo2, isInterStateSupply, splitGSTAmount } from '@/lib/gst-utils'
import { assertJEBalance } from '@/lib/je-balance'
// ---- SECURITY PATCH v1 imports ----
import { requireAuthAndTenant, requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'
// v4.155: Auto Excel backup after every sale create/update/delete
import { triggerAutoBackup } from '@/lib/auto-backup'
// -----------------------------------

/**
 * Sales API — SECURITY-PATCHED reference implementation.
 *
 * Demonstrates the pattern to apply to ALL other API routes:
 *   1. requireAuthAndTenant at the top of every action
 *   2. db.$transaction around multi-step writes
 *   3. writeAuditLog inside the transaction
 *   4. Surface partial failures to the client (no silent console.error)
 *
 * See SECURITY_PATCH.md for the 5-line change pattern to apply to the
 * other 30 API routes.
 */

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // ============================================================
    // CREATE SALE
    // ============================================================
    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Sanitize numeric fields
      const sanitize = (v: unknown, fallback = 0): number => {
        const n = typeof v === 'number' ? v : Number(v)
        return Number.isFinite(n) ? n : fallback
      }
      const data = { ...body.data, tenantId: access.tenantId }
      data.subtotal = roundTo2(sanitize(data.subtotal))
      data.gstAmount = roundTo2(sanitize(data.gstAmount))
      data.totalAmount = roundTo2(sanitize(data.totalAmount))
      data.amountPaid = roundTo2(sanitize(data.amountPaid))
      data.amountReceived = roundTo2(sanitize(data.amountReceived || data.amountPaid))
      data.partyAddress = data.partyAddress || null
      data.partyGst = data.partyGst || null
      data.notes = data.notes || null
      data.invoiceFile = data.invoiceFile || null
      // v4.106: Persist paymentMode, invoiceStatus, upiAmount
      data.paymentMode = data.paymentMode || null
      data.invoiceStatus = data.invoiceStatus || 'CONFIRMED'
      data.upiAmount = roundTo2(sanitize(data.upiAmount))
      // v6.25.0: Sale-level discount percentage
      data.discountPercent = sanitize(data.discountPercent, 0)

      // The sale ledger posts gross revenue, a separate discount expense, and GST.
      // Keep the invoice total consistent with that accounting equation before
      // any inventory, party-balance, or journal writes begin.
      if (data.discountPercent < 0 || data.discountPercent > 100) {
        return NextResponse.json({
          error: 'Sale discount must be between 0% and 100%.',
          code: 'INVALID_SALE_DISCOUNT',
        }, { status: 422 })
      }
      const saleDiscountAmount = roundTo2(data.subtotal * data.discountPercent / 100)
      const expectedTotalAmount = roundTo2(data.subtotal - saleDiscountAmount + data.gstAmount)
      if (Math.abs(roundTo2(data.totalAmount - expectedTotalAmount)) > 0.01) {
        return NextResponse.json({
          error: 'Sale total must equal subtotal minus discount plus GST. Review the invoice amounts and try again.',
          code: 'SALE_TOTAL_MISMATCH',
          expectedTotal: expectedTotalAmount,
          receivedTotal: data.totalAmount,
        }, { status: 422 })
      }
      data.totalAmount = expectedTotalAmount

      // v4.125: Anti-Negative Value Validation — GST compliance
      // Sales amounts can NEVER be negative. Opening/closing/stock can never be negative.
      // Per GST law, negative invoices are invalid — credit notes must be used instead.
      const negativeFields: string[] = []
      if (data.subtotal < 0) negativeFields.push('subtotal')
      if (data.gstAmount < 0) negativeFields.push('gstAmount')
      if (data.totalAmount < 0) negativeFields.push('totalAmount')
      if (data.amountPaid < 0) negativeFields.push('amountPaid')
      if (data.amountReceived < 0) negativeFields.push('amountReceived')
      if (data.upiAmount < 0) negativeFields.push('upiAmount')
      // Check item-level negative values
      const items = typeof data.items === 'string' ? JSON.parse(data.items) : data.items
      if (Array.isArray(items)) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          if (item.qty !== undefined && item.qty < 0) negativeFields.push(`item[${i}].qty`)
          if (item.rate !== undefined && item.rate < 0) negativeFields.push(`item[${i}].rate`)
          if (item.discount !== undefined && item.discount < 0) negativeFields.push(`item[${i}].discount`)
          if (item.amount !== undefined && item.amount < 0) negativeFields.push(`item[${i}].amount`)
          if (item.total !== undefined && item.total < 0) negativeFields.push(`item[${i}].total`)
        }
      }
      if (negativeFields.length > 0) {
        return NextResponse.json({
          error: `Negative values are not allowed in sales. The following fields have negative values: ${negativeFields.join(', ')}. Per GST law, if you need to reverse a sale, issue a Credit Note instead of entering negative values.`,
          fields: negativeFields,
          code: 'NEGATIVE_VALUE_NOT_ALLOWED',
        }, { status: 422 })
      }
      data.createdBy = access.userId  // ← use authenticated user, not body
      if (!data.date || isNaN(new Date(data.date).getTime())) {
        return NextResponse.json({ error: 'Invalid date provided' }, { status: 400 })
      }
      data.date = new Date(data.date)

      // v6.18: CASH CUSTOMER RULE — cash sales are allowed as CONFIRMED
      // provided balance due = 0 (which the payment-status logic below
      // guarantees by forcing amountReceived = totalAmount for cash sales).
      // Previously: blocked ALL cash customers from being saved as CONFIRMED
      // and forced them to QUOTATION — that was wrong because a fully-paid
      // cash sale is a legitimate finalized sale.
      // The confirm-sale action still blocks cash customers with balance due > 0.
      const isCashSale = (data.partyName || '').trim().toLowerCase() === 'cash'

      // Payment status logic — cash sales are always fully paid (balance due = 0)
      if (isCashSale) {
        data.paymentStatus = 'RECEIVED'
        data.amountReceived = data.totalAmount
        data.amountPaid = data.totalAmount
      } else {
        if (data.paymentStatus === 'UNPAID') data.paymentStatus = 'PENDING'
        if (data.paymentStatus === 'PAID') data.paymentStatus = 'RECEIVED'
        if (!data.paymentStatus) data.paymentStatus = 'PENDING'
        if (data.paymentStatus === 'RECEIVED') {
          data.amountReceived = data.totalAmount
          data.amountPaid = data.totalAmount
        } else if (data.paymentStatus === 'PARTIAL') {
          data.amountReceived = data.amountReceived || data.amountPaid || 0
          data.amountPaid = data.amountReceived
        } else {
          data.amountReceived = data.amountReceived || 0
          data.amountPaid = data.amountReceived
        }
      }
      data.amountReceived = roundTo2(data.amountReceived)
      data.amountPaid = roundTo2(data.amountPaid)

      // Customer advances must be recorded through an explicit advance workflow.
      // Do not let an invoice payment exceed the invoice total: the sale JE only
      // allocates the invoice amount between Cash and Accounts Receivable.
      if (!isCashSale && data.amountReceived > data.totalAmount) {
        return NextResponse.json({
          error: 'Amount received cannot exceed the sale total. Record any customer advance separately.',
          code: 'PAYMENT_EXCEEDS_TOTAL',
        }, { status: 422 })
      }

      // ---- SECURITY PATCH v1: wrap ALL side-effects in a transaction ----
      // Either the sale, inventory, debtors, party, and journal entry all
      // commit together, or none of them do. No more silent partial failures.
      // ----------------------------------------------------------------
      const warnings: string[] = []

      const sale = await db.$transaction(async (tx) => {
        // 1. Create the sale
        const sale = await tx.sale.create({ data })

        // 2. Inventory deduction (with BOM support)
        const items = JSON.parse(body.data.items || '[]')
        for (const item of items) {
          // v4.66: Skip inventory operations for SERVICE items (e.g., BizBook Pro subscription, consulting, installation fees)
          // Services have no physical stock to deduct.
          if (item.saleItemType === 'SERVICE') continue
          if (!item.name || !item.qty || item.qty <= 0) continue

          // Use tx for all queries inside transaction
          let existingItem = await tx.inventoryItem.findFirst({
            where: { tenantId: access.tenantId, name: { equals: item.name, mode: 'insensitive' }, isDeleted: false },
          })
          // Use HSN only as a fallback when the item name did not match; an OR
          // query can select a different item with a shared HSN and deduct wrong stock.
          if (!existingItem && item.hsn) {
            existingItem = await tx.inventoryItem.findFirst({
              where: { tenantId: access.tenantId, hsnCode: item.hsn, isDeleted: false },
            })
          }

          if (existingItem) {
            if (existingItem.itemType === 'FINISHED_PRODUCT') {
              const product = await tx.product.findFirst({
                where: { name: { equals: existingItem.name }, tenantId: access.tenantId, isDeleted: false },
                include: { ingredients: { include: { inventoryItem: true } } },
              })

              if (product && product.ingredients.length > 0) {
                for (const ingredient of product.ingredients) {
                  const rawItem = await tx.inventoryItem.findFirst({
                    where: { id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false },
                  })
                  if (!rawItem) {
                    throw new Error(`CRITICAL_BLOCK_422: BOM ingredient ${ingredient.inventoryItemId} is missing or outside this tenant.`)
                  }
                  const qtyNeeded = ingredient.quantity * (item.qty || 0)
                  if (!Number.isFinite(qtyNeeded) || qtyNeeded <= 0) {
                    throw new Error(`CRITICAL_BLOCK_422: Invalid BOM quantity for ingredient "${rawItem.name}".`)
                  }
                  const decrement = await tx.inventoryItem.updateMany({
                    where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: qtyNeeded } },
                    data: { currentStock: { decrement: qtyNeeded } },
                  })
                  if (decrement.count !== 1) {
                    throw new Error(`CRITICAL_BLOCK_422: Insufficient physical inventory balance for BOM ingredient "${rawItem.name}". Requested: ${qtyNeeded}, Available: ${rawItem.currentStock}.`)
                  }
                  const updatedRaw = await tx.inventoryItem.findFirst({
                    where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false },
                  })
                  if (!updatedRaw) throw new Error(`CRITICAL_BLOCK_422: BOM ingredient "${rawItem.name}" was removed during sale.`)
                  await tx.inventoryItem.update({
                    where: { id: updatedRaw.id },
                    data: { value: roundTo2(updatedRaw.currentStock * updatedRaw.purchasePrice) },
                  })
                }
              }
              const quantity = Number(item.qty)
              if (!Number.isFinite(quantity) || quantity <= 0) {
                throw new Error(`CRITICAL_BLOCK_422: Invalid sale quantity for "${existingItem.name}".`)
              }
              const decrement = await tx.inventoryItem.updateMany({
                where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: quantity } },
                data: { currentStock: { decrement: quantity } },
              })
              if (decrement.count !== 1) {
                throw new Error(`CRITICAL_BLOCK_422: Insufficient physical inventory balance for "${existingItem.name}". Requested: ${quantity}, Available: ${existingItem.currentStock}.`)
              }
              const updatedItem = await tx.inventoryItem.findFirst({
                where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
              })
              if (!updatedItem) throw new Error(`CRITICAL_BLOCK_422: Inventory item "${existingItem.name}" was removed during sale.`)
              await tx.inventoryItem.update({
                where: { id: updatedItem.id },
                data: {
                  value: roundTo2(updatedItem.currentStock * updatedItem.purchasePrice),
                  ...(item.rate && item.rate > 0 ? { salePrice: roundTo2(item.rate) } : {}),
                },
              })
            } else {
              const quantity = Number(item.qty)
              if (!Number.isFinite(quantity) || quantity <= 0) {
                throw new Error(`CRITICAL_BLOCK_422: Invalid sale quantity for "${existingItem.name}".`)
              }
              const decrement = await tx.inventoryItem.updateMany({
                where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: quantity } },
                data: { currentStock: { decrement: quantity } },
              })
              if (decrement.count !== 1) {
                throw new Error(`CRITICAL_BLOCK_422: Insufficient physical inventory balance for "${existingItem.name}". Requested: ${quantity}, Available: ${existingItem.currentStock}.`)
              }
              const updatedItem = await tx.inventoryItem.findFirst({
                where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
              })
              if (!updatedItem) throw new Error(`CRITICAL_BLOCK_422: Inventory item "${existingItem.name}" was removed during sale.`)
              await tx.inventoryItem.update({
                where: { id: updatedItem.id },
                data: {
                  value: roundTo2(updatedItem.currentStock * updatedItem.purchasePrice),
                  ...(item.rate && item.rate > 0 ? { salePrice: roundTo2(item.rate) } : {}),
                },
              })
            }
          } else {
            // Stock-tracked goods must exist in inventory before sale. Auto-creating
            // a zero-stock row while allowing the sale would bypass stock validation.
            throw new Error(`CRITICAL_BLOCK_422: Inventory item "${item.name}" is not registered in this tenant. Create it in Inventory and receive stock before selling.`)
          }
        }

        // 3. Receivables update
        if (!isCashSale && data.paymentStatus !== 'RECEIVED') {
          const amountDue = roundTo2(data.totalAmount - (data.amountReceived || 0))
          if (amountDue > 0) {
            const existingDebtor = await tx.debtor.findFirst({
              where: { name: data.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (existingDebtor) {
              if ((await tx.debtor.updateMany({
                where: { id: existingDebtor.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: amountDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: debtor balance changed during transaction')
              }
            } else {
              await tx.debtor.create({
                data: {
                  name: data.partyName,
                  address: data.partyAddress || null,
                  gstNumber: data.partyGst || null,
                  openingBalance: 0,
                  currentBalance: amountDue,
                  tenantId: access.tenantId,
                },
              })
            }

            // Update Party currentBalance
            const existingParty = await tx.party.findFirst({
              where: { name: data.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (existingParty) {
              if ((await tx.party.updateMany({
                where: { id: existingParty.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: amountDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: party balance changed during transaction')
              }
            }
          }
        }

        // 4. Auto party get-or-create
        if (!isCashSale) {
          const existingParty = await tx.party.findFirst({
            where: { name: data.partyName, tenantId: access.tenantId, isDeleted: false },
          })
          if (!existingParty) {
            await tx.party.create({
              data: {
                name: data.partyName,
                address: data.partyAddress || null,
                gstNumber: data.partyGst || null,
                type: 'CUSTOMER',
                currentBalance: data.paymentStatus !== 'RECEIVED'
                  ? roundTo2(data.totalAmount - (data.amountReceived || 0))
                  : 0,
                tenantId: access.tenantId,
              },
            })
          }
        }

        // 5. Journal entry (double-entry accounting)
        // v6.28.6: Removed `if (accounts.length > 0)` guard — it silently skipped
        // JE posting for new tenants who hadn't seeded the CoA, causing permanent
        // GL desync. Now we always ensure required accounts exist (create on-the-fly
        // if missing), matching the pattern used by expenses/receipts/payments.
        const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
        {
          const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
          let debtorsAccount = findAccount('10300')
          let cashAccount = findAccount('10100')
          let salesAccount = findAccount('40100')
          let cgstPayableAccount = findAccount('20201')
          let sgstPayableAccount = findAccount('20202')
          let igstPayableAccount = findAccount('20203')
          let gstPayableAccount = findAccount('20200')

          if (!debtorsAccount) debtorsAccount = await tx.account.create({ data: { accountCode: '10300', name: 'Accounts Receivable', type: 'Asset', tenantId: access.tenantId } })
          if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId: access.tenantId } })
          if (!salesAccount) salesAccount = await tx.account.create({ data: { accountCode: '40100', name: 'Sales Revenue', type: 'Revenue', tenantId: access.tenantId } })
          if (!cgstPayableAccount) cgstPayableAccount = await tx.account.create({ data: { accountCode: '20201', name: 'CGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!sgstPayableAccount) sgstPayableAccount = await tx.account.create({ data: { accountCode: '20202', name: 'SGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!igstPayableAccount) igstPayableAccount = await tx.account.create({ data: { accountCode: '20203', name: 'IGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!gstPayableAccount) gstPayableAccount = await tx.account.create({ data: { accountCode: '20200', name: 'GST Payable', type: 'Liability', tenantId: access.tenantId } })

          const jeLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = []
          // v4.159: Split Dr Cash (for amountReceived) + Dr Debtors (for remainder) on partial payments
          // Was: single Dr line for full totalAmount to either Cash or Debtors
          const amountReceived = roundTo2(sale.amountReceived || 0)
          const amountDue = roundTo2(sale.totalAmount - amountReceived)
          if (isCashSale || amountReceived > 0) {
            // Dr Cash for the received portion
            jeLines.push({
              accountId: cashAccount!.id,
              debit: amountReceived,
              credit: 0,
              description: `Cash received for ${sale.invoiceNumber}`,
            })
          }
          if (!isCashSale && amountDue > 0) {
            // Dr Debtors for the unpaid portion
            jeLines.push({
              accountId: debtorsAccount!.id,
              debit: amountDue,
              credit: 0,
              description: `Receivable from ${sale.partyName} for ${sale.invoiceNumber}`,
            })
          }
          // v6.28.5: CRITICAL FIX — credit the GROSS subtotal to Sales Revenue
          // and post the sale-level discount as a separate Dr Discount Allowed.
          // This is the standard GAAP double-entry:
          //
          //   Dr Cash            = amountReceived
          //   Dr Accounts Recv.  = totalAmount - amountReceived
          //   Dr Discount Allowed = saleDiscountAmount (if discountPercent > 0)
          //   Cr Sales Revenue   = subtotal (GROSS, before sale-level discount)
          //   Cr GST Payable     = gstAmount (if > 0)
          //
          // Balance check:
          //   Debits = amountReceived + (totalAmount - amountReceived) + discountAllowed
          //          = totalAmount + discountAllowed
          //   Credits = subtotal + gstAmount
          //           = (taxableAmount + discountAllowed) + gstAmount
          //           = (totalAmount - gstAmount + discountAllowed) + gstAmount
          //           = totalAmount + discountAllowed  ✓
          //
          // PREVIOUS BUG (v6.28.2): credited `postDiscountRevenue = totalAmount - gstAmount`
          // (the NET post-discount revenue) AND debited Discount Allowed. This
          // double-counted the discount, making debits exceed credits by discountAllowed.
          // For sales without a sale-level discount, it credited totalAmount - gstAmount
          // instead of subtotal, causing a ₹gstAmount shortfall (the GST line was
          // posted separately but the Sales credit was reduced by the same amount,
          // so the net effect was correct ONLY if the GST line was also posted —
          // but if gstAmount was 0 in the DB while the Sale Register displayed a
          // tax-inclusive total, the JE was short by the entire tax amount).
          //
          // v6.28.7: CRITICAL FIX — when gstAmount = 0 (non-GST / 0% / exempt),
          // credit the FULL totalAmount to Sales Revenue. When gstAmount > 0,
          // credit subtotal (= totalAmount - gstAmount) to Sales Revenue and
          // gstAmount to GST Payable separately.
          //
          // For INV-384603 (non-GST): totalAmount=8000, gstAmount=0
          //   Dr Cash = 2000, Dr AR = 6000, Cr Sales = 8000  ✓
          //
          // For a GST sale: totalAmount=8000, gstAmount=950, subtotal=7050
          //   Dr Cash = 2000, Dr AR = 6000, Cr Sales = 7050, Cr GST = 950  ✓
          // v6.29.2: CRITICAL FIX — grossSubtotal must use sale.subtotal when
          // available, NOT totalAmount, so sale-level discounts post correctly.
          // The v6.28.7 logic (totalAmount when gstAmount=0) was correct only
          // when discountPercent=0; with a discount it produced an unbalanced
          // JE (Dr > Cr by the discount amount). See src/lib/gl-posting.ts.
          const grossSubtotal = sale.subtotal && sale.subtotal > 0
            ? sale.subtotal
            : (sale.gstAmount || 0) > 0
              ? roundTo2(sale.totalAmount - (sale.gstAmount || 0))
              : sale.totalAmount
          const saleDiscountAmount = roundTo2(grossSubtotal * (sale.discountPercent || 0) / 100)

          jeLines.push({
            accountId: salesAccount!.id,
            debit: 0,
            credit: grossSubtotal,
            description: `Sale ${sale.invoiceNumber}`,
          })
          // If there's a sale-level discount, post it to Discount Allowed (40150)
          if (saleDiscountAmount > 0.01) {
            let discountAllowedAccount = findAccount('40150')
            if (!discountAllowedAccount) {
              discountAllowedAccount = await tx.account.create({
                data: { accountCode: '40150', name: 'Discount Allowed', type: 'Expense', tenantId: access.tenantId, isActive: true }
              })
            }
            jeLines.push({
              accountId: discountAllowedAccount.id,
              debit: saleDiscountAmount,
              credit: 0,
              description: `Invoice-level discount on ${sale.invoiceNumber}`,
            })
          }

          if (sale.gstAmount > 0) {
            const tenant = await tx.tenant.findUnique({ where: { id: access.tenantId } })
            const tenantGstin = tenant?.gstNumber || ''
            const partyGst = sale.partyGst || ''

            if (tenantGstin && partyGst) {
              const interState = isInterStateSupply(tenantGstin, partyGst)
              const { cgst, sgst, igst } = splitGSTAmount(sale.gstAmount, interState)
              if (interState) {
                if (igst > 0) jeLines.push({ accountId: igstPayableAccount!.id, debit: 0, credit: roundTo2(igst), description: `IGST on sale ${sale.invoiceNumber}` })
              } else {
                if (cgst > 0) jeLines.push({ accountId: cgstPayableAccount!.id, debit: 0, credit: roundTo2(cgst), description: `CGST on sale ${sale.invoiceNumber}` })
                if (sgst > 0) jeLines.push({ accountId: sgstPayableAccount!.id, debit: 0, credit: roundTo2(sgst), description: `SGST on sale ${sale.invoiceNumber}` })
              }
            } else {
              jeLines.push({ accountId: gstPayableAccount!.id, debit: 0, credit: roundTo2(sale.gstAmount), description: `GST on sale ${sale.invoiceNumber} (GSTINs missing)` })
            }
          }

          // v6.28.6: Assert JE balances before posting — catches calculation bugs
          assertJEBalance(jeLines, `Sale CREATE ${sale.invoiceNumber}`)

          await tx.journalEntry.create({
            data: {
              entryDate: sale.date,
              reference: sale.invoiceNumber,
              description: `Sale invoice ${sale.invoiceNumber} to ${sale.partyName}`,
              sourceType: 'SALE',
              sourceId: sale.id,
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: { create: jeLines },
            },
          })
        }

        // v6.28.6: REMOVED auto-receipt creation (was Fix C-5).
        // The Sale JE already records the cash flow (Dr Cash = amountReceived).
        // Creating a separate Receipt record caused double-counting when the
        // Receipts API later posted its own JE (Dr Cash / Cr AR). The auto-
        // receipt also had no JE of its own, making it an "orphan" that could
        // never be cleanly reversed via the Receipts API.
        //
        // Users who want a receipt record should create it explicitly via the
        // Receipts module, which properly posts the JE and links to the sale.

        // 6. Audit log (inside transaction — commits or rolls back with the sale)
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'CREATE',
            entityType: 'Sale',
            entityId: sale.id,
            entityName: sale.invoiceNumber,
            changes: JSON.stringify({
              invoiceNumber: sale.invoiceNumber,
              partyName: sale.partyName,
              totalAmount: sale.totalAmount,
              paymentStatus: sale.paymentStatus,
            }),
          },
        })

        return sale
      })

      // ---- SECURITY PATCH v1: include warnings in response ----
      // v4.155: Auto Excel backup after every sale create
      triggerAutoBackup(tenantId, 'sale:create')
      return NextResponse.json({ sale, warnings })
      // --------------------------------------------------------
    }

    // ============================================================
    // UPDATE SALE
    // ============================================================
    if (action === 'update') {
      // ---- SECURITY PATCH v1: auth + tenant access + role ----
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------------

      const { id, data: requestData } = body
      if (typeof id !== 'string' || !id.trim() || !requestData || typeof requestData !== 'object' || Array.isArray(requestData)) {
        return NextResponse.json({ error: 'A valid sale ID and update object are required' }, { status: 400 })
      }

      // Only business-editable fields may be changed from the client. Ownership,
      // audit identity, soft-delete state, versioning and government-issued IDs
      // are server-controlled and are deliberately excluded.
      const editableSaleFields = new Set([
        'invoiceNumber', 'date', 'partyName', 'partyAddress', 'partyGst', 'items',
        'subtotal', 'gstAmount', 'totalAmount', 'paymentStatus', 'paymentMode',
        'upiAmount', 'amountReceived', 'amountPaid',
        'discountPercent', 'notes', 'invoiceFile',
      ])
      const data: Record<string, any> = Object.fromEntries(
        Object.entries(requestData).filter(([key]) => editableSaleFields.has(key))
      )
      if (Object.keys(data).length === 0) {
        return NextResponse.json({ error: 'No editable sale fields were supplied' }, { status: 400 })
      }

      // Validate and normalize the editable date before opening the transaction.
      if (data.date !== undefined) {
        const parsedDate = new Date(data.date)
        if (Number.isNaN(parsedDate.getTime())) {
          return NextResponse.json({ error: 'Invalid date provided' }, { status: 400 })
        }
        data.date = parsedDate
      }

      // Verify sale belongs to this tenant (was missing in original!)
      const oldSale = await db.sale.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!oldSale) {
        return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
      }

      // Reject malformed numeric input instead of silently coercing it to zero.
      // This prevents NaN, blank strings and negative amounts from reaching the
      // accounting, payment and inventory side-effects below.
      const numericSaleFields = [
        'amountReceived', 'amountPaid', 'subtotal', 'gstAmount',
        'totalAmount', 'upiAmount', 'discountPercent',
      ] as const
      for (const field of numericSaleFields) {
        if (data[field] === undefined) continue
        const rawValue = data[field]
        if (rawValue === null || (typeof rawValue === 'string' && rawValue.trim() === '')) {
          return NextResponse.json({ error: `Invalid numeric value for ${field}`, code: 'SALE_INVALID_NUMBER', field }, { status: 422 })
        }
        const parsed = typeof rawValue === 'number' ? rawValue : Number(rawValue)
        if (!Number.isFinite(parsed) || parsed < 0) {
          return NextResponse.json({ error: `Invalid numeric value for ${field}; a finite non-negative number is required`, code: 'SALE_INVALID_NUMBER', field }, { status: 422 })
        }
        if (field === 'discountPercent' && parsed > 100) {
          return NextResponse.json({ error: 'Discount percentage must be between 0 and 100', code: 'SALE_INVALID_DISCOUNT' }, { status: 422 })
        }
        data[field] = roundTo2(parsed)
      }

      // Validate replacement items before any database write. A string quantity
      // such as "abc" previously passed the truthy/<= 0 checks and later became
      // NaN during stock calculations.
      if (data.items !== undefined) {
        let parsedItems: unknown
        try {
          parsedItems = typeof data.items === 'string' ? JSON.parse(data.items) : data.items
        } catch {
          return NextResponse.json({ error: 'Sale items must contain valid JSON', code: 'SALE_INVALID_ITEMS' }, { status: 400 })
        }
        if (!Array.isArray(parsedItems)) {
          return NextResponse.json({ error: 'Sale items must be an array', code: 'SALE_INVALID_ITEMS' }, { status: 422 })
        }
        for (let index = 0; index < parsedItems.length; index++) {
          const item = parsedItems[index]
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return NextResponse.json({ error: `Invalid sale item at row ${index + 1}`, code: 'SALE_INVALID_ITEMS', index }, { status: 422 })
          }
          if (typeof item.name !== 'string' || !item.name.trim()) {
            return NextResponse.json({ error: `Sale item name is required at row ${index + 1}`, code: 'SALE_INVALID_ITEMS', index }, { status: 422 })
          }
          const quantity = typeof item.qty === 'number' ? item.qty : (typeof item.qty === 'string' && item.qty.trim() !== '' ? Number(item.qty) : Number.NaN)
          if (!Number.isFinite(quantity) || quantity <= 0) {
            return NextResponse.json({ error: `Sale item quantity must be a finite number greater than zero at row ${index + 1}`, code: 'SALE_INVALID_ITEM_QUANTITY', index }, { status: 422 })
          }
          for (const field of ['rate', 'discount', 'amount', 'total'] as const) {
            if (item[field] === undefined) continue
            const rawValue = item[field]
            const parsed = typeof rawValue === 'number' ? rawValue
              : typeof rawValue === 'string' && rawValue.trim() !== '' ? Number(rawValue)
              : Number.NaN
            if (!Number.isFinite(parsed) || parsed < 0) {
              return NextResponse.json({ error: `Sale item ${field} must be a finite non-negative number at row ${index + 1}`, code: 'SALE_INVALID_ITEMS', index, field }, { status: 422 })
            }
          }
        }
        if (Array.isArray(data.items)) data.items = JSON.stringify(data.items)
      }

      const sanitize = (v: unknown, fallback = 0): number => {
        const n = typeof v === 'number' ? v : Number(v)
        return Number.isFinite(n) ? n : fallback
      }

      // ---- SECURITY PATCH v1: transaction + audit log ----
      // Read the authoritative old sale inside a serializable transaction. The
      // earlier tenant-scoped read above is only a fast not-found check.
      const sale = await db.$transaction(async (tx) => {
        const oldSale = await tx.sale.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!oldSale) throw new Error('SALE_NOT_FOUND')

        const partyName = String(data.partyName ?? oldSale.partyName).trim()
        const isCashSale = partyName.toLowerCase() === 'cash'
        const effectiveTotalAmount = roundTo2(sanitize(data.totalAmount ?? oldSale.totalAmount))
        const requestedPaymentStatus = String(data.paymentStatus ?? oldSale.paymentStatus ?? 'PENDING').toUpperCase()
        const normalizedPaymentStatus = requestedPaymentStatus === 'UNPAID' ? 'PENDING'
          : requestedPaymentStatus === 'PAID' ? 'RECEIVED'
          : requestedPaymentStatus
        if (!['PENDING', 'PARTIAL', 'RECEIVED'].includes(normalizedPaymentStatus)) {
          throw new Error('SALE_INVALID_PAYMENT_STATUS')
        }

        // Persist a coherent payment snapshot on every update, even when the
        // caller changes only the customer or invoice total.
        if (isCashSale || normalizedPaymentStatus === 'RECEIVED') {
          data.paymentStatus = 'RECEIVED'
          data.amountReceived = effectiveTotalAmount
          data.amountPaid = effectiveTotalAmount
        } else {
          const received = roundTo2(sanitize(
            data.amountReceived ?? data.amountPaid ?? oldSale.amountReceived ?? oldSale.amountPaid
          ))
          if (received < 0 || received > effectiveTotalAmount) {
            throw new Error('SALE_INVALID_RECEIVED_AMOUNT')
          }
          data.paymentStatus = normalizedPaymentStatus
          data.amountReceived = received
          data.amountPaid = received
        }

        // updateMany enforces tenant + soft-delete scope at write time too.
        const updateResult = await tx.sale.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false },
          data,
        })
        if (updateResult.count !== 1) throw new Error('SALE_NOT_FOUND')
        const sale = await tx.sale.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!sale) throw new Error('SALE_NOT_FOUND')

        // v4.159: Reverse old inventory with BOM awareness (was name-only — silently corrupted raw material stock)
        const oldItems = JSON.parse(oldSale.items || '[]')
        for (const item of oldItems) {
          // v4.66: Skip SERVICE items — they were never deducted from inventory at create time
          if (item.saleItemType === 'SERVICE') continue
          if (!item.name || !item.qty || item.qty <= 0) continue
          const existingItem = await tx.inventoryItem.findFirst({
            where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false },
          })
          if (!existingItem) throw new Error(`SALE_INVENTORY_MISSING: Cannot reverse stock for "${item.name}" because the tenant inventory item is missing or deleted`)
          {
            // v4.159: If this was a FINISHED_PRODUCT, also restore the raw materials that were consumed via BOM
            if (existingItem.itemType === 'FINISHED_PRODUCT') {
              const product = await tx.product.findFirst({
                where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false },
                include: { ingredients: true },
              })
              if (product && product.ingredients.length > 0) {
                for (const ingredient of product.ingredients) {
                  const rawItem = await tx.inventoryItem.findFirst({
                    where: { id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false },
                  })
                  if (!rawItem) throw new Error(`SALE_BOM_INVENTORY_MISSING: ingredient ${ingredient.inventoryItemId} is missing or unavailable in this tenant`)
                  {
                    const restoreQty = ingredient.quantity * Number(item.qty)
                    if (!Number.isFinite(restoreQty) || restoreQty <= 0) throw new Error(`SALE_INVENTORY_MISSING: Invalid stored BOM quantity for "${rawItem.name}"`)
                    const restored = await tx.inventoryItem.updateMany({
                      where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false },
                      data: { currentStock: { increment: restoreQty } },
                    })
                    if (restored.count !== 1) throw new Error(`SALE_INVENTORY_MISSING: Cannot restore BOM ingredient "${rawItem.name}"`)
                    const restoredRaw = await tx.inventoryItem.findFirst({
                      where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false },
                    })
                    if (!restoredRaw) throw new Error(`SALE_INVENTORY_MISSING: BOM ingredient "${rawItem.name}" disappeared during restoration`)
                    await tx.inventoryItem.update({
                      where: { id: restoredRaw.id },
                      data: { value: roundTo2(restoredRaw.currentStock * restoredRaw.purchasePrice) },
                    })
                  }
                }
              }
            }
            // Restore the finished product / raw material itself
            const restoreQty = Number(item.qty)
            if (!Number.isFinite(restoreQty) || restoreQty <= 0) throw new Error(`SALE_INVENTORY_MISSING: Invalid stored quantity for "${existingItem.name}"`)
            const restored = await tx.inventoryItem.updateMany({
              where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
              data: { currentStock: { increment: restoreQty } },
            })
            if (restored.count !== 1) throw new Error(`SALE_INVENTORY_MISSING: Cannot restore stock for "${existingItem.name}"`)
            const restoredItem = await tx.inventoryItem.findFirst({
              where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!restoredItem) throw new Error(`SALE_INVENTORY_MISSING: Inventory item "${existingItem.name}" disappeared during restoration`)
            await tx.inventoryItem.update({
              where: { id: restoredItem.id },
              data: { value: roundTo2(restoredItem.currentStock * restoredItem.purchasePrice) },
            })
          }
        }
        // v4.159: Apply new inventory with BOM awareness + anti-negative guard
        const newItems = JSON.parse(sale.items || '[]')
        for (const item of newItems) {
          // v4.66: Skip SERVICE items — do not deduct stock for services
          if (item.saleItemType === 'SERVICE') continue
          if (!item.name || !item.qty || item.qty <= 0) continue
          const existingItem = await tx.inventoryItem.findFirst({
            where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false },
          })
          if (!existingItem) throw new Error(`CRITICAL_BLOCK_422: Inventory item "${item.name}" is not registered in this tenant. Create it in Inventory and receive stock before selling.`)
          {
            // v4.159: If this is a FINISHED_PRODUCT, deduct raw materials via BOM
            if (existingItem.itemType === 'FINISHED_PRODUCT') {
              const product = await tx.product.findFirst({
                where: { name: { equals: item.name }, tenantId: access.tenantId },
                include: { ingredients: true },
              })
              if (product && product.ingredients.length > 0) {
                for (const ingredient of product.ingredients) {
                  const rawItem = await tx.inventoryItem.findFirst({
                    where: { id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false },
                  })
                  if (!rawItem) throw new Error(`SALE_BOM_INVENTORY_MISSING: ingredient ${ingredient.inventoryItemId} is missing or unavailable in this tenant`)
                  {
                    const consumeQty = ingredient.quantity * Number(item.qty)
                    if (!Number.isFinite(consumeQty) || consumeQty <= 0) throw new Error(`CRITICAL_BLOCK_422: Invalid BOM quantity for ingredient "${rawItem.name}"`)
                    const consumed = await tx.inventoryItem.updateMany({
                      where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: consumeQty } },
                      data: { currentStock: { decrement: consumeQty } },
                    })
                    if (consumed.count !== 1) throw new Error(`CRITICAL_BLOCK_422: Insufficient raw material "${rawItem.name}" for BOM. Requested: ${consumeQty}, available: ${rawItem.currentStock}`)
                    const consumedRaw = await tx.inventoryItem.findFirst({
                      where: { id: rawItem.id, tenantId: access.tenantId, isDeleted: false },
                    })
                    if (!consumedRaw) throw new Error(`SALE_BOM_INVENTORY_MISSING: ingredient "${rawItem.name}" disappeared during sale update`)
                    await tx.inventoryItem.update({
                      where: { id: consumedRaw.id },
                      data: { value: roundTo2(consumedRaw.currentStock * consumedRaw.purchasePrice) },
                    })
                  }
                }
              }
            }
            // Deduct the finished product / raw material itself
            const consumeQty = Number(item.qty)
            if (!Number.isFinite(consumeQty) || consumeQty <= 0) throw new Error(`CRITICAL_BLOCK_422: Invalid sale quantity for "${item.name}"`)
            const consumed = await tx.inventoryItem.updateMany({
              where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: consumeQty } },
              data: { currentStock: { decrement: consumeQty } },
            })
            if (consumed.count !== 1) throw new Error(`CRITICAL_BLOCK_422: Insufficient stock for "${item.name}". Requested: ${consumeQty}, available: ${existingItem.currentStock}`)
            const consumedItem = await tx.inventoryItem.findFirst({
              where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false },
            })
            if (!consumedItem) throw new Error(`SALE_INVENTORY_MISSING: Inventory item "${item.name}" disappeared during sale update`)
            await tx.inventoryItem.update({
              where: { id: consumedItem.id },
              data: {
                value: roundTo2(consumedItem.currentStock * consumedItem.purchasePrice),
                ...(item.rate && item.rate > 0 ? { salePrice: roundTo2(item.rate) } : {}),
              },
            })
          }
        }

        // v6.26.3: Reverse old debtor balance + add new debtor balance
        const oldIsCash = oldSale.partyName.trim().toLowerCase() === 'cash'
        if (!oldIsCash && oldSale.paymentStatus !== 'RECEIVED') {
          const oldDue = roundTo2(oldSale.totalAmount - (oldSale.amountReceived || oldSale.amountPaid || 0))
          if (oldDue > 0) {
            const oldDebtor = await tx.debtor.findFirst({
              where: { name: oldSale.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (oldDebtor) {
              if ((await tx.debtor.updateMany({
                where: { id: oldDebtor.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { decrement: oldDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: debtor balance changed during transaction')
              }
            }
          }
        }
        // Reverse the old customer's party-ledger receivable as well as the
        // debtor sub-ledger. Party.currentBalance is shared with purchase-side
        // balances, so subtract only this sale's prior outstanding amount.
        if (!oldIsCash && oldSale.paymentStatus !== 'RECEIVED') {
          const oldPartyDue = roundTo2(oldSale.totalAmount - (oldSale.amountReceived || oldSale.amountPaid || 0))
          if (oldPartyDue > 0) {
            const oldParty = await tx.party.findFirst({
              where: { name: oldSale.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (oldParty) {
              if ((await tx.party.updateMany({
                where: { id: oldParty.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { decrement: oldPartyDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: party balance changed during transaction')
              }
            }
          }
        }

        // Add new debtor balance
        const newIsCash = sale.partyName.trim().toLowerCase() === 'cash'
        if (!newIsCash && sale.paymentStatus !== 'RECEIVED') {
          const newDue = roundTo2(sale.totalAmount - (sale.amountReceived || 0))
          if (newDue > 0) {
            const existingDebtor = await tx.debtor.findFirst({
              where: { name: sale.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (existingDebtor) {
              if ((await tx.debtor.updateMany({
                where: { id: existingDebtor.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: newDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: debtor balance changed during transaction')
              }
            } else {
              await tx.debtor.create({
                data: {
                  name: sale.partyName,
                  address: sale.partyAddress || null,
                  gstNumber: sale.partyGst || null,
                  openingBalance: 0,
                  currentBalance: newDue,
                  tenantId: access.tenantId,
                },
              })
            }
            // Update Party currentBalance
            const existingParty = await tx.party.findFirst({
              where: { name: sale.partyName, tenantId: access.tenantId, isDeleted: false },
            })
            if (existingParty) {
              if ((await tx.party.updateMany({
                where: { id: existingParty.id, tenantId: access.tenantId, isDeleted: false },
                data: { currentBalance: { increment: newDue } },
              })).count !== 1) {
                throw new Error('SALES_LEDGER_CONFLICT: party balance changed during transaction')
              }
            }
          }
        }

        // v6.28.0: CRITICAL FIX — reverse the original auto-posted Journal Entry
        // and post a new one with the updated sale amounts. Previously the UPDATE
        // action reversed inventory + debtor balances but left the original JE in
        // the GL forever, so the Trial Balance showed pre-edit amounts while P&L
        // showed post-edit amounts — they could never reconcile.
        //
        // This mirrors the Sale DELETE pattern (lines ~716-740) for the reversal,
        // then re-runs the same JE-creation logic as CREATE (lines ~300-382) with
        // the updated sale record.
        // v6.28.6: CRITICAL FIX — reverse ALL existing SALE JEs for this sale
        // (not just the first one). Previously `findFirst` only reversed the
        // OLDEST JE, leaving stale JEs from prior edits to accumulate in the GL.
        // Now we use `findMany` and reverse every matching JE.
        // v6.28.6: CRITICAL FIX — reverse ALL existing SALE JEs for this sale
        // (not just the first one). Previously `findFirst` only reversed the
        // OLDEST JE, leaving stale JEs from prior edits to accumulate in the GL.
        // Now we use `findMany` and reverse every matching JE.
        const existingSaleJEs = await tx.journalEntry.findMany({
          where: { sourceType: 'SALE', sourceId: sale.id, tenantId: access.tenantId },
          include: { lines: true },
        })
        for (const existingJE of existingSaleJEs) {
          await tx.journalEntry.create({
            data: {
              entryDate: new Date(),
              reference: `REVERSAL-${existingJE.reference || sale.id.slice(0, 8)}`,
              description: `Reversal of sale ${sale.invoiceNumber} (edited)`,
              sourceType: 'MANUAL',
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: {
                create: existingJE.lines.map(l => ({
                  accountId: l.accountId,
                  debit: l.credit,
                  credit: l.debit,
                  description: `Reversal: ${l.description || ''}`,
                })),
              },
            },
          })
          const claimed = await tx.journalEntry.updateMany({
            where: { id: existingJE.id, sourceType: 'SALE', sourceId: sale.id, tenantId: access.tenantId },
            data: { sourceType: 'SALE_REVERSED' },
          })
          if (claimed.count !== 1) throw new Error('SALE_JOURNAL_ALREADY_REVERSED')
        }

        // v6.28.6: Fix C-3 — ALWAYS post a new JE (even if no existing JEs were
        // found to reverse). Previously this was nested inside `if (originalJE)`,
        // so sales created before the CoA was seeded could never get a JE even
        // after editing.
        {
          // Step 2: Post a new JE with the updated sale amounts (same logic as CREATE)
          const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
          const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
          let debtorsAccount = findAccount('10300')
          let cashAccount = findAccount('10100')
          let salesAccount = findAccount('40100')
          let cgstPayableAccount = findAccount('20201')
          let sgstPayableAccount = findAccount('20202')
          let igstPayableAccount = findAccount('20203')
          let gstPayableAccount = findAccount('20200')

          if (!debtorsAccount) debtorsAccount = await tx.account.create({ data: { accountCode: '10300', name: 'Accounts Receivable', type: 'Asset', tenantId: access.tenantId } })
          if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId: access.tenantId } })
          if (!salesAccount) salesAccount = await tx.account.create({ data: { accountCode: '40100', name: 'Sales Revenue', type: 'Revenue', tenantId: access.tenantId } })
          if (!cgstPayableAccount) cgstPayableAccount = await tx.account.create({ data: { accountCode: '20201', name: 'CGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!sgstPayableAccount) sgstPayableAccount = await tx.account.create({ data: { accountCode: '20202', name: 'SGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!igstPayableAccount) igstPayableAccount = await tx.account.create({ data: { accountCode: '20203', name: 'IGST Payable', type: 'Liability', tenantId: access.tenantId } })
          if (!gstPayableAccount) gstPayableAccount = await tx.account.create({ data: { accountCode: '20200', name: 'GST Payable', type: 'Liability', tenantId: access.tenantId } })

          const newJELines: Array<{ accountId: string; debit: number; credit: number; description: string }> = []
          const isCashSaleUpdated = (sale.partyName || '').trim().toLowerCase() === 'cash'
          const amountReceivedUpdated = roundTo2(sale.amountReceived || 0)
          const amountDueUpdated = roundTo2(sale.totalAmount - amountReceivedUpdated)
          if (isCashSaleUpdated || amountReceivedUpdated > 0) {
            newJELines.push({ accountId: cashAccount!.id, debit: amountReceivedUpdated, credit: 0, description: `Cash received for ${sale.invoiceNumber}` })
          }
          if (!isCashSaleUpdated && amountDueUpdated > 0) {
            newJELines.push({ accountId: debtorsAccount!.id, debit: amountDueUpdated, credit: 0, description: `Receivable from ${sale.partyName} for ${sale.invoiceNumber}` })
          }
          // v6.28.7: Same fix as CREATE — when gstAmount=0, credit full totalAmount
          const grossSubtotalUpd = (sale.gstAmount || 0) > 0
            ? (sale.subtotal || roundTo2(sale.totalAmount - (sale.gstAmount || 0)))
            : sale.totalAmount
          const saleDiscountAmountUpd = roundTo2(grossSubtotalUpd * (sale.discountPercent || 0) / 100)
          newJELines.push({ accountId: salesAccount!.id, debit: 0, credit: grossSubtotalUpd, description: `Sale ${sale.invoiceNumber} (updated)` })
          if (saleDiscountAmountUpd > 0.01) {
            let discountAllowedAccountUpd = findAccount('40150')
            if (!discountAllowedAccountUpd) {
              discountAllowedAccountUpd = await tx.account.create({
                data: { accountCode: '40150', name: 'Discount Allowed', type: 'Expense', tenantId: access.tenantId, isActive: true }
              })
            }
            newJELines.push({ accountId: discountAllowedAccountUpd.id, debit: saleDiscountAmountUpd, credit: 0, description: `Invoice-level discount on ${sale.invoiceNumber} (updated)` })
          }

          if (sale.gstAmount > 0) {
            const tenant = await tx.tenant.findUnique({ where: { id: access.tenantId } })
            const tenantGstin = tenant?.gstNumber || ''
            const partyGst = sale.partyGst || ''
            if (tenantGstin && partyGst) {
              const interState = isInterStateSupply(tenantGstin, partyGst)
              const { cgst, sgst, igst } = splitGSTAmount(sale.gstAmount, interState)
              if (interState) {
                if (igst > 0) newJELines.push({ accountId: igstPayableAccount!.id, debit: 0, credit: roundTo2(igst), description: `IGST on sale ${sale.invoiceNumber}` })
              } else {
                if (cgst > 0) newJELines.push({ accountId: cgstPayableAccount!.id, debit: 0, credit: roundTo2(cgst), description: `CGST on sale ${sale.invoiceNumber}` })
                if (sgst > 0) newJELines.push({ accountId: sgstPayableAccount!.id, debit: 0, credit: roundTo2(sgst), description: `SGST on sale ${sale.invoiceNumber}` })
              }
            } else {
              newJELines.push({ accountId: gstPayableAccount!.id, debit: 0, credit: roundTo2(sale.gstAmount), description: `GST on sale ${sale.invoiceNumber} (GSTINs missing)` })
            }
          }

          // v6.28.6: Assert the re-posted JE balances
          assertJEBalance(newJELines, `Sale UPDATE ${sale.invoiceNumber}`)

          await tx.journalEntry.create({
            data: {
              entryDate: sale.date,
              reference: `${sale.invoiceNumber}-R`,
              description: `Sale invoice ${sale.invoiceNumber} to ${sale.partyName} (re-posted after edit)`,
              sourceType: 'SALE',
              sourceId: sale.id,
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: { create: newJELines },
            },
          })
        }

        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'UPDATE',
            entityType: 'Sale',
            entityId: sale.id,
            entityName: sale.invoiceNumber,
            changes: JSON.stringify({ before: { ...oldSale, items: undefined }, after: { ...sale, items: undefined } }),
          },
        })

        return sale
      }, { isolationLevel: 'Serializable' })

      // v4.155: Auto Excel backup after every sale update
      triggerAutoBackup(tenantId, 'sale:update')
      return NextResponse.json({ sale })
    }

    // ============================================================
    // DELETE SALE (soft-delete)
    // ============================================================
    if (action === 'delete') {
      // ---- SECURITY PATCH v1: restrict delete to admins ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // -------------------------------------------------------

      const { id } = body

      const sale = await db.sale.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
      })
      if (!sale) {
        return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
      }

      // ---- SECURITY PATCH v1: transaction-wrapped reversal ----
      await db.$transaction(async (tx) => {
        // v4.159: Reverse inventory with BOM awareness (was name-only — raw materials stayed consumed forever)
        const items = JSON.parse(sale.items || '[]')
        for (const item of items) {
          // v4.66: Skip SERVICE items — they were never deducted from inventory at create time
          if (item.saleItemType === 'SERVICE') continue
          if (!item.name || !item.qty || item.qty <= 0) continue
          const existingItem = await tx.inventoryItem.findFirst({
            where: { name: { equals: item.name }, tenantId: access.tenantId, isDeleted: false },
          })
          if (existingItem) {
            // v4.159: If this was a FINISHED_PRODUCT, restore the raw materials that were consumed via BOM
            if (existingItem.itemType === 'FINISHED_PRODUCT') {
              const product = await tx.product.findFirst({
                where: { name: { equals: item.name }, tenantId: access.tenantId },
                include: { ingredients: true },
              })
              if (product && product.ingredients.length > 0) {
                for (const ingredient of product.ingredients) {
                  const rawItem = await tx.inventoryItem.findFirst({
                    where: { id: ingredient.inventoryItemId, tenantId: access.tenantId, isDeleted: false },
                  })
                  if (!rawItem) throw new Error(`SALE_BOM_INVENTORY_MISSING: ingredient ${ingredient.inventoryItemId} is missing or unavailable in this tenant`)
                  {
                    const restoreQty = ingredient.quantity * (item.qty || 0)
                    const newRawStock = rawItem.currentStock + restoreQty
                    await tx.inventoryItem.update({
                      where: { id: rawItem.id },
                      data: { currentStock: newRawStock, value: roundTo2(newRawStock * rawItem.purchasePrice) },
                    })
                  }
                }
              }
            }
            // Restore the finished product / raw material itself
            const newStock = existingItem.currentStock + (item.qty || 0)
            await tx.inventoryItem.update({
              where: { id: existingItem.id },
              data: { currentStock: newStock, value: roundTo2(newStock * existingItem.purchasePrice) },
            })
          }
        }

        // Reverse the outstanding receivable from both customer ledgers.
        // Derive the amount from the invoice/payment figures, not the status
        // label: legacy records can have a stale PAID/RECEIVED status.
        const isCash = sale.partyName.trim().toLowerCase() === 'cash'
        const due = roundTo2(sale.totalAmount - (sale.amountReceived ?? sale.amountPaid ?? 0))
        if (!isCash && due > 0) {
          const debtors = await tx.debtor.findMany({
            where: { name: { equals: sale.partyName, mode: 'insensitive' }, tenantId: access.tenantId, isDeleted: false },
          })
          if (debtors.length > 1) throw new Error('SALES_PARTY_LEDGER_AMBIGUOUS: multiple debtor records match this customer')
          const debtor = debtors[0]
          if (debtor && (await tx.debtor.updateMany({
            where: { id: debtor.id, tenantId: access.tenantId, isDeleted: false },
            data: { currentBalance: { decrement: due } },
          })).count !== 1) {
            throw new Error('SALES_LEDGER_CONFLICT: debtor balance changed during transaction')
          }

          const parties = await tx.party.findMany({
            where: { name: { equals: sale.partyName, mode: 'insensitive' }, tenantId: access.tenantId, isDeleted: false },
          })
          if (parties.length > 1) throw new Error('SALES_PARTY_LEDGER_AMBIGUOUS: multiple party records match this customer')
          const party = parties[0]
          if (party && (await tx.party.updateMany({
            where: { id: party.id, tenantId: access.tenantId, isDeleted: false },
            data: { currentBalance: { decrement: due } },
          })).count !== 1) {
            throw new Error('SALES_LEDGER_CONFLICT: party balance changed during transaction')
          }
        }

        // v6.28.6: Reverse ALL existing SALE JEs (not just the first one)
        const allSaleJEs = await tx.journalEntry.findMany({
          where: { sourceType: 'SALE', sourceId: sale.id, tenantId: access.tenantId },
          include: { lines: true },
        })
        for (const originalJE of allSaleJEs) {
          assertJEBalance(originalJE.lines, `Sale DELETE source ${sale.invoiceNumber}`)
          const reversalLines = originalJE.lines.map(l => ({
            accountId: l.accountId,
            debit: l.credit,
            credit: l.debit,
            description: `Reversal: ${l.description || ''}`,
          }))
          assertJEBalance(reversalLines, `Sale DELETE reversal ${sale.invoiceNumber}`)
          await tx.journalEntry.create({
            data: {
              entryDate: new Date(),
              reference: `REVERSAL-${originalJE.reference || sale.id.slice(0, 8)}`,
              description: `Reversal of sale ${sale.invoiceNumber} (deleted)`,
              sourceType: 'MANUAL',
              isPosted: true,
              tenantId: access.tenantId,
              createdBy: access.userId,
              lines: {
                create: reversalLines,
              },
            },
          })
          const claimed = await tx.journalEntry.updateMany({
            where: { id: originalJE.id, sourceType: 'SALE', sourceId: sale.id, tenantId: access.tenantId },
            data: { sourceType: 'SALE_REVERSED' },
          })
          if (claimed.count !== 1) throw new Error('SALE_JOURNAL_ALREADY_REVERSED')
        }

        // Soft-delete the sale
        await tx.sale.update({
          where: { id: sale.id },
          data: { isDeleted: true, deletedAt: new Date() },
        })

        // Audit log
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'DELETE',
            entityType: 'Sale',
            entityId: sale.id,
            entityName: sale.invoiceNumber,
            changes: JSON.stringify({ reason: 'User deletion' }),
          },
        })
      })

      // v4.155: Auto Excel backup after sale delete
      triggerAutoBackup(tenantId, 'sale:delete')
      return NextResponse.json({ success: true })
    }

    // ============================================================
    // v4.106: CONFIRM SALE — Convert quotation to confirmed sale
    // ============================================================
    if (action === 'confirm-sale') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      const sale = await db.sale.findFirst({ where: { id, tenantId: access.tenantId, isDeleted: false } })
      if (!sale) {
        return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
      }

      // v6.18: CASH CUSTOMER RULE — can only confirm if balance due = 0.
      // A cash sale means full payment was received at the time of sale.
      // If there's an outstanding balance, it's not really a cash sale —
      // the user must either enter the full amount received or change the
      // customer name to a real name (credit sale).
      // (Previously: blocked ALL cash customers unconditionally — that was
      //  wrong because the create/update flow already forces amountReceived
      //  = totalAmount for cash customers, so balance due is always 0.)
      const isCashCustomer = (sale.partyName || '').trim().toLowerCase() === 'cash'
      if (isCashCustomer) {
        const balanceDue = roundTo2(sale.totalAmount - (sale.amountReceived || sale.amountPaid || 0))
        if (balanceDue > 0) {
          return NextResponse.json({
            error: `Cannot confirm a cash sale with an outstanding balance of ₹${balanceDue.toFixed(2)}. A cash sale must be fully paid at the time of confirmation. Either edit the sale to enter the full amount received, or change the customer name to a real name to process it as a credit sale.`,
            code: 'CASH_CUSTOMER_BALANCE_DUE',
            balanceDue,
          }, { status: 422 })
        }
      }

      await db.$transaction(async (tx) => {
        await tx.sale.update({ where: { id }, data: { invoiceStatus: 'CONFIRMED' } })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId, userId: access.userId, userName: access.user.name,
            action: 'UPDATE', entityType: 'Sale', entityId: sale.id, entityName: sale.invoiceNumber,
            changes: JSON.stringify({ invoiceStatus: 'QUOTATION → CONFIRMED' }),
          },
        })
      })

      return NextResponse.json({ success: true, message: 'Sale confirmed' })
    }

    // ============================================================
    // LIST SALES
    // ============================================================
    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate, search } = body
      const where: Record<string, unknown> = {
        tenantId: access.tenantId,    // ← use access.tenantId, not body.tenantId
        isDeleted: false,
      }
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

      const sales = await db.sale.findMany({ where, orderBy: { date: 'desc' } })
      const total = await db.sale.count({ where })
      return NextResponse.json({ sales, total })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('Sales error:', error)
    // v4.9: Spec Section 14 Rule 2.1 — Anti-Negative Stock returns HTTP 422
    if (error?.message?.includes('CRITICAL_BLOCK_422')) {
      return NextResponse.json(
        {
          error: 'Insufficient physical inventory balance. Transaction aborted to prevent data corruption.',
          code: 'INSUFFICIENT_STOCK',
          details: error.message.replace('CRITICAL_BLOCK_422: ', ''),
        },
        { status: 422 }
      )
    }
    if (error?.message === 'SALE_NOT_FOUND') {
      return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
    }
    if (error?.message === 'SALE_INVALID_RECEIVED_AMOUNT') {
      return NextResponse.json({ error: 'Amount received must be between zero and the sale total.', code: 'SALE_INVALID_RECEIVED_AMOUNT' }, { status: 422 })
    }
    if (error?.message === 'SALE_INVALID_PAYMENT_STATUS') {
      return NextResponse.json({ error: 'Invalid sale payment status.', code: 'SALE_INVALID_PAYMENT_STATUS' }, { status: 422 })
    }
    if (error?.message?.startsWith('SALE_INVENTORY_MISSING:') || error?.message?.startsWith('SALE_BOM_INVENTORY_MISSING:')) {
      return NextResponse.json({ error: 'Sale inventory references are no longer valid. Refresh inventory and correct the sale before retrying.', code: 'SALE_INVENTORY_INTEGRITY_CONFLICT', details: error.message }, { status: 409 })
    }
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
    if (code === 'P2034') {
      return NextResponse.json({ error: 'Inventory changed concurrently. Refresh stock and retry the sale.', code: 'SALE_STOCK_CONCURRENCY_CONFLICT' }, { status: 409 })
    }
    // v4.159: Return actual error message for debugging (was hiding behind "Internal server error")
    const errMsg = error?.message || 'Internal server error'
    return NextResponse.json({ error: errMsg, stack: error?.stack?.slice(0, 300) }, { status: 500 })
  }
}
