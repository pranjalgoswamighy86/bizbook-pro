import { roundTo2, splitGSTAmount } from '@/lib/gst-utils'
import { resolveSupplyJurisdiction } from '@/lib/gst-compliance-policy'
import { assertJEBalance } from '@/lib/je-balance'
import { allocateBatchStock } from '@/lib/batch-allocation'

/**
 * Finalize a saved sale inside the caller's Prisma transaction.
 * The caller must invoke this exactly once, only when no SALE journal entry
 * already exists for the source sale. Quotations are drafts until confirmation.
 */
export async function finalizeSaleInTransaction(tx: any, sale: any, access: any): Promise<any> {
  const data = sale
  const saleItems = JSON.parse(sale.items || '[]')
  const isCashSale = String(sale.partyName || '').trim().toLowerCase() === 'cash'
// 2. Inventory deduction (with BOM support)
const items = saleItems
let cogsAmount = 0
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
    const costQuantity = Number(item.qty)
    const unitCost = Number(existingItem.purchasePrice)
    if (!Number.isFinite(costQuantity) || costQuantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
      throw new Error(`CRITICAL_BLOCK_422: Invalid inventory cost or quantity for "${existingItem.name}".`)
    }
    cogsAmount += roundTo2(existingItem.currentStock * unitCost) - roundTo2((existingItem.currentStock - costQuantity) * unitCost)
    if (existingItem.itemType === 'FINISHED_PRODUCT') {
      // Production already consumes BOM raw materials and increases finished stock.
      // A sale must decrement only the finished-goods item; deducting its BOM here
      // would consume the same raw materials a second time.
      const quantity = Number(item.qty)
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error(`CRITICAL_BLOCK_422: Invalid sale quantity for "${existingItem.name}".`)
      }
      const decrement = await tx.inventoryItem.updateMany({
        where: { id: existingItem.id, tenantId: access.tenantId, isDeleted: false, currentStock: { gte: quantity } },
        data: { currentStock: { decrement: quantity }, version: { increment: 1 } },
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
        data: { currentStock: { decrement: quantity }, version: { increment: 1 } },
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
    const activeBatchCount = await tx.batch.count({
      where: { tenantId: access.tenantId, inventoryItemId: existingItem.id, isActive: true },
    })
    if (activeBatchCount > 0) {
      await allocateBatchStock(tx, {
        tenantId: access.tenantId,
        inventoryItemId: existingItem.id,
        quantity: Number(item.qty),
        sourceType: 'SALE',
        sourceId: sale.id,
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
  let cogsAccount = findAccount('50100')
  let inventoryAccount = findAccount('10400')
  if (roundTo2(cogsAmount) > 0 && !cogsAccount) cogsAccount = await tx.account.create({ data: { accountCode: '50100', name: 'Cost of Goods Sold', type: 'Expense', tenantId: access.tenantId } })
  if (roundTo2(cogsAmount) > 0 && !inventoryAccount) inventoryAccount = await tx.account.create({ data: { accountCode: '10400', name: 'Inventory', type: 'Asset', tenantId: access.tenantId } })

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

    if (!tenantGstin) throw new Error(`SALE_GST_SUPPLIER_STATE_MISSING: Configure the business GSTIN before posting GST for ${sale.invoiceNumber}.`)
    const jurisdiction = resolveSupplyJurisdiction({
      supplierGstin: tenantGstin,
      placeOfSupply: sale.placeOfSupply,
      buyerGstin: partyGst,
    })
    if (jurisdiction.interState === null) {
      throw new Error(`SALE_GST_JURISDICTION_UNDETERMINED: Enter a valid Place of Supply or buyer GSTIN for ${sale.invoiceNumber}.`)
    }
    const { cgst, sgst, igst } = splitGSTAmount(sale.gstAmount, jurisdiction.interState)
    if (jurisdiction.interState) {
      if (igst > 0) jeLines.push({ accountId: igstPayableAccount!.id, debit: 0, credit: roundTo2(igst), description: `IGST on sale ${sale.invoiceNumber}` })
    } else {
      if (cgst > 0) jeLines.push({ accountId: cgstPayableAccount!.id, debit: 0, credit: roundTo2(cgst), description: `CGST on sale ${sale.invoiceNumber}` })
      if (sgst > 0) jeLines.push({ accountId: sgstPayableAccount!.id, debit: 0, credit: roundTo2(sgst), description: `SGST on sale ${sale.invoiceNumber}` })
    }
  }

  // Inventory relief follows the stock item's purchase-cost valuation. Finished goods
  // use their weighted-average finished-goods cost; BOM ingredients are not consumed here.
  const roundedCogsAmount = roundTo2(cogsAmount)
  if (roundedCogsAmount > 0) {
    if (!cogsAccount || !inventoryAccount) throw new Error('SALE_COGS_ACCOUNTS_MISSING')
    jeLines.push({ accountId: cogsAccount.id, debit: roundedCogsAmount, credit: 0, description: `Cost of goods sold for ${sale.invoiceNumber}` })
    jeLines.push({ accountId: inventoryAccount.id, debit: 0, credit: roundedCogsAmount, description: `Inventory relief for ${sale.invoiceNumber}` })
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


  return sale
}
