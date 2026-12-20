import { NextRequest, NextResponse } from 'next/server'
import { analyzeWithAI } from '@/lib/multi-ai'
import { db } from '@/lib/db-soft-delete'
import { postPurchaseJE } from '@/lib/gl-posting'
import { roundTo2, reconcileInvoiceLineTaxes } from '@/lib/gst-utils'
import { getPurchaseLineUnitCost } from '@/lib/purchase-inventory-cost'
import { triggerAutoBackup } from '@/lib/auto-backup'
import { writeFile, mkdir, unlink } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { execFile } from 'child_process'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
import { MAX_LOCAL_VISION_IMAGE_BYTES } from '@/lib/ai-import-file-policy'

const MAX_INVOICE_BYTES = 10 * 1024 * 1024
const MAX_REQUEST_BYTES = 14 * 1024 * 1024
const UPLOAD_ROOT = process.env.BIZBOOK_UPLOAD_DIR ||
  (process.env.NODE_ENV === 'production' ? '/app/data/uploaded-invoices' : join(process.cwd(), 'uploaded-invoices'))

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

async function readLimitedJson(req: NextRequest): Promise<any> {
  const reader = req.body?.getReader()
  if (!reader) throw new Error('EMPTY_REQUEST_BODY')

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    totalBytes += value.byteLength
    if (totalBytes > MAX_REQUEST_BYTES) {
      await reader.cancel()
      throw new RangeError('REQUEST_TOO_LARGE')
    }
    chunks.push(value)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function hasExpectedFileSignature(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-'
  if (mimeType === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  if (mimeType === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (mimeType === 'image/webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  return false
}

// Store original invoice files in a persistent, tenant-specific folder.
async function saveInvoiceFile(base64DataUrl: string, tenantId: string): Promise<string> {
  const match = base64DataUrl.match(/^data:(application\/pdf|image\/jpeg|image\/png|image\/webp);base64,([A-Za-z0-9+/]+={0,2})$/)
  if (!match) throw new Error('Unsupported invoice file format')

  const mimeType = match[1]
  const base64 = match[2]
  const buffer = Buffer.from(base64, 'base64')
  if (!buffer.length || buffer.length > MAX_INVOICE_BYTES ||
      buffer.toString('base64').replace(/=+$/, '') !== base64.replace(/=+$/, '') ||
      !hasExpectedFileSignature(buffer, mimeType)) {
    throw new Error('Invoice file is invalid or exceeds the 10 MB size limit')
  }

  const safeTenantId = tenantId.replace(/[^a-zA-Z0-9_-]/g, '')
  if (!safeTenantId) throw new Error('Invalid business ID')
  const tenantDirectory = join(UPLOAD_ROOT, safeTenantId)
  await mkdir(tenantDirectory, { recursive: true })
  const fileName = `${randomUUID()}.${MIME_EXTENSIONS[mimeType]}`
  await writeFile(join(tenantDirectory, fileName), buffer, { flag: 'wx' })
  return `${safeTenantId}/${fileName}`
}

// Extract searchable PDF text locally; uploaded content is never sent to hosted AI.
async function extractPdfText(pdfBase64: string): Promise<string> {
  const tempDir = join(process.cwd(), 'temp')
  await mkdir(tempDir, { recursive: true })
  const pdfPath = join(tempDir, `${randomUUID()}.pdf`)
  try {
    await writeFile(pdfPath, Buffer.from(pdfBase64, 'base64'), { flag: 'wx' })
    return await new Promise<string>((resolve, reject) => {
      execFile('pdftotext', ['-layout', '-f', '1', '-l', '3', pdfPath, '-'], { timeout: 30000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) reject(new Error('Could not extract searchable text. Scanned PDFs require a private vision-capable model.'))
        else resolve(String(stdout || '').slice(0, 30000))
      })
    })
  } finally { try { await unlink(pdfPath) } catch {} }
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before buffering invoice JSON or file data.
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const contentLength = Number(req.headers.get('content-length') || 0)
    if (contentLength > MAX_REQUEST_BYTES) {
      return NextResponse.json({ error: 'Invoice file exceeds the 10 MB upload limit.' }, { status: 413 })
    }
    let body: any
    try {
      body = await readLimitedJson(req)
    } catch (error) {
      if (error instanceof RangeError) {
        return NextResponse.json({ error: 'Invoice file exceeds the 10 MB upload limit.' }, { status: 413 })
      }
      return NextResponse.json({ error: 'Invalid or missing invoice request body.' }, { status: 400 })
    }
    const { invoiceImage, tenantId, autoSave } = body

    if (!invoiceImage) {
      return NextResponse.json({ error: 'No invoice file provided' }, { status: 400 })
    }
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return NextResponse.json({ error: 'A business must be selected before analyzing an invoice' }, { status: 400 })
    }

    // Authenticate before any paid AI request, file write, or auto-save side effect.
    const auth = await requireAuthAndTenant(req, tenantId)
    if (auth instanceof NextResponse) return auth
    const authorizedTenantId = auth.tenantId
    if (typeof invoiceImage !== 'string') {
      return NextResponse.json({ error: 'Invalid invoice file data.' }, { status: 400 })
    }
    const invoiceMatch = invoiceImage.match(/^data:(application\/pdf|image\/jpeg|image\/png|image\/webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    if (!invoiceMatch || invoiceMatch[2].length % 4 === 1) {
      return NextResponse.json({ error: 'Only valid PDF, JPEG, PNG, or WebP invoice files are accepted.' }, { status: 415 })
    }
    const invoiceBuffer = Buffer.from(invoiceMatch[2], 'base64')
    if (!invoiceBuffer.length || invoiceBuffer.length > MAX_INVOICE_BYTES ||
        invoiceBuffer.toString('base64').replace(/=+$/, '') !== invoiceMatch[2].replace(/=+$/, '') ||
        !hasExpectedFileSignature(invoiceBuffer, invoiceMatch[1])) {
      return NextResponse.json({ error: 'Invoice file is invalid or exceeds the 10 MB size limit.' }, { status: 413 })
    }

    let pdfText = ''
    let prompt = ''
    let imageDataUrl: string | undefined
    if (invoiceMatch[1] !== 'application/pdf') {
      if (invoiceBuffer.byteLength > MAX_LOCAL_VISION_IMAGE_BYTES) {
        return NextResponse.json({ error: 'Invoice images must be 5 MB or smaller for private visual analysis.' }, { status: 413 })
      }
      imageDataUrl = invoiceImage
      prompt = `Inspect this invoice image and extract only the visible printed information. Return only valid JSON:
{"invoiceNumber":"","date":"YYYY-MM-DD","supplierName":"","supplierAddress":"","supplierGST":"","subtotal":0,"totalTax":0,"totalAmount":0,"items":[{"name":"","category":"","hsn":"","unit":"PCS","qty":0,"rate":0,"gstPercent":0,"taxAmount":0,"mrp":0,"discount":0}]}
Read small text carefully. If a field is unreadable or absent, use an empty string or zero and do not guess. Copy printed totals exactly. Flag uncertainty in a concise field only if the schema permits; never invent values. JSON only.`
    } else {
      try { pdfText = await extractPdfText(invoiceMatch[2]) }
      catch (error) {
        console.error('[analyze-invoice] PDF text extraction failed:', error)
        return NextResponse.json({ error: 'Unable to extract searchable PDF text.', code: 'PDF_TEXT_EXTRACTION_FAILED' }, { status: 415 })
      }
      if (!pdfText.trim()) return NextResponse.json({ error: 'This PDF contains no searchable text. Scanned PDFs require a private page-rendering and OCR pipeline and cannot be sent to a hosted provider.' }, { status: 415 })
      prompt = `Extract invoice information from the supplied searchable PDF text. Return only valid JSON:
{"invoiceNumber":"","date":"YYYY-MM-DD","supplierName":"","supplierAddress":"","supplierGST":"","subtotal":0,"totalTax":0,"totalAmount":0,"items":[{"name":"","category":"","hsn":"","unit":"PCS","qty":0,"rate":0,"gstPercent":0,"taxAmount":0,"mrp":0,"discount":0}]}
Copy printed invoice totals exactly; do not invent missing values. Use empty strings or zero for unknown fields. Extract only values present in the document. JSON only.`
    }
    const aiResult = await analyzeWithAI(prompt, pdfText || undefined, imageDataUrl, { jsonMode: true, maxTokens: 4000 })
    const content = aiResult.result
    console.log('[analyze-invoice] Local LLM response length:', content.length)

    // Try to parse the JSON from the response
    let analysis
    try {
      let jsonStr = content.trim()
      const codeBlockMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/)
      if (codeBlockMatch) {
        jsonStr = codeBlockMatch[1].trim()
      }
      analysis = JSON.parse(jsonStr)
    } catch (firstError) {
      try {
        const jsonObjectMatch = content.match(/\{[\s\S]*\}/)
        if (jsonObjectMatch) {
          analysis = JSON.parse(jsonObjectMatch[0])
        }
      } catch (secondError) {
        console.error('[analyze-invoice] JSON parse failed. Raw content:', content.substring(0, 500))
        return NextResponse.json({
          analysis: null,
          rawContent: content,
          error: 'Could not parse invoice data. AI response was not valid JSON. Please fill manually.'
        })
      }
    }

    if (!analysis) {
      return NextResponse.json({
        analysis: null,
        rawContent: content,
        error: 'No data extracted from invoice. Please fill manually.'
      })
    }

    // Validate minimum required fields
    if (!analysis.items || !Array.isArray(analysis.items) || analysis.items.length === 0) {
      return NextResponse.json({
        analysis: null,
        rawContent: content,
        error: 'No items found in the invoice. Please fill manually.'
      })
    }

    // Normalize field names - VLM may return alternate field names
    analysis.items = analysis.items.map((item: Record<string, unknown>) => ({
      name: item.name || item.description || item.itemName || item.product || '',
      category: item.category || item.type || '',
      hsn: item.hsn || item.hsnCode || item.sac || '',
      unit: item.unit || item.uom || 'PCS',
      qty: Number(item.qty || item.quantity || item.qtySold || 1),
      rate: Number(item.rate || item.unitPrice || item.price || item.ratePerUnit || 0),
      gstPercent: Number(item.gstPercent || item.gstPercentage || item.gstRate || item.taxPercent || item.taxRate || 0),
      taxAmount: Number(item.taxAmount || item.tax || item.gstAmount || 0),
      mrp: Number(item.mrp || item.maximumRetailPrice || 0),
      discount: Number(item.discount || item.discountAmount || 0),
    }))

    // Normalize top-level fields
    analysis.invoiceNumber = analysis.invoiceNumber || analysis.invoiceNo || analysis.billNumber || ''
    analysis.supplierName = analysis.supplierName || analysis.vendorName || analysis.sellerName || analysis.partyName || ''
    analysis.supplierAddress = analysis.supplierAddress || analysis.vendorAddress || analysis.address || ''
    analysis.supplierGST = analysis.supplierGST || analysis.vendorGST || analysis.gstin || ''

    // ===== INVOICE TOTAL RECONCILIATION =====
    // Use the invoice's printed totals as the AUTHORITATIVE source
    const invoiceSubtotal = Number(analysis.subtotal || analysis.taxableAmount || analysis.subTotal || 0)
    const invoiceTotalTax = Number(analysis.totalTax || analysis.totalTaxAmount || analysis.totalGst || 0)
    const invoiceGrandTotal = Number(analysis.totalAmount || analysis.grandTotal || analysis.billTotal || 0)

    // Calculate item-level base amounts from extracted data
    const itemBaseAmounts = analysis.items.map((item: any) => {
      return (item.qty || 0) * (item.rate || 0) - (item.discount || 0)
    })
    const calculatedSubtotal = itemBaseAmounts.reduce((sum: number, amt: number) => sum + amt, 0)

    // Calculate VLM-extracted per-item tax amounts
    const vlmItemTaxes = analysis.items.map((item: any) => item.taxAmount || 0)
    const vlmTotalTax = vlmItemTaxes.reduce((sum: number, amt: number) => sum + amt, 0)

    // Also calculate tax using VLM-extracted gstPercent values
    const vlmPercentTaxes = analysis.items.map((item: any, idx: number) => {
      return itemBaseAmounts[idx] * ((item.gstPercent || 0) / 100)
    })
    const vlmPercentTotalTax = vlmPercentTaxes.reduce((sum: number, amt: number) => sum + amt, 0)

    console.log(`[analyze-invoice] Invoice totals — Subtotal: ₹${invoiceSubtotal}, Tax: ₹${invoiceTotalTax}, Grand Total: ₹${invoiceGrandTotal}`)
    console.log(`[analyze-invoice] Calculated item subtotal: ₹${Math.round(calculatedSubtotal * 100) / 100}`)
    console.log(`[analyze-invoice] VLM per-item tax amounts total: ₹${Math.round(vlmTotalTax * 100) / 100}`)
    console.log(`[analyze-invoice] VLM gstPercent-derived tax total: ₹${Math.round(vlmPercentTotalTax * 100) / 100}`)

    // ===== DECISION LOGIC: Which tax values to trust? =====
    // The invoice's printed total tax is ALWAYS the most authoritative source.
    // VLM per-item tax amounts and gstPercent are OFTEN WRONG (hallucinated rates).
    // We will ALWAYS reconcile against the invoice total tax.

    if (invoiceTotalTax > 0) {
      // Preserve each extracted GST rate. Reconcile only the line tax amounts
      // to the printed invoice total; never replace mixed rates with one blended rate.
      const reconciliation = reconcileInvoiceLineTaxes(analysis.items, invoiceTotalTax)
      analysis.items = reconciliation.items
      if (reconciliation.requiresReview) {
        analysis.taxAllocationRequiresReview = true
        console.warn('[analyze-invoice] Printed GST total could not be allocated to lines; manual GST review required.')
      }
      console.log(`[analyze-invoice] Printed GST total ₹${invoiceTotalTax}; allocated line tax ₹${reconciliation.allocatedTax}; manual review: ${reconciliation.requiresReview}`)
    } else {
      // No invoice total tax available — fall back to per-item values
      // But check if per-item tax amounts vs gstPercent give different results
      const hasItemTaxAmounts = analysis.items.some((item: any) => item.taxAmount > 0)

      if (hasItemTaxAmounts) {
        // Use per-item tax amounts as-is
        analysis.items = analysis.items.map((item: any, idx: number) => {
          const baseAmount = itemBaseAmounts[idx]
          const taxAmt = item.taxAmount || 0
          return {
            ...item,
            taxAmount: Math.round(taxAmt * 100) / 100,
            gstPercent: item.gstPercent > 0 ? item.gstPercent : (baseAmount > 0 ? Math.round((taxAmt / baseAmount) * 10000) / 100 : 0),
          }
        })
      } else if (vlmPercentTotalTax > 0) {
        // Only gstPercent values available — calculate tax from them
        analysis.items = analysis.items.map((item: any, idx: number) => {
          const baseAmount = itemBaseAmounts[idx]
          const taxAmt = baseAmount * ((item.gstPercent || 0) / 100)
          return {
            ...item,
            taxAmount: Math.round(taxAmt * 100) / 100,
          }
        })
      } else {
        // No tax information at all — set all to 0
        analysis.items = analysis.items.map((item: any) => ({
          ...item,
          gstPercent: 0,
          taxAmount: 0,
        }))
      }
    }

    // ===== FINAL RECONCILIATION: Verify calculated totals match invoice totals =====
    const finalItemTaxes = analysis.items.map((item: any) => item.taxAmount || 0)
    const finalTotalTax = finalItemTaxes.reduce((sum: number, amt: number) => sum + amt, 0)
    const finalSubtotal = analysis.items.reduce((sum: number, item: any) => sum + ((item.qty || 0) * (item.rate || 0) - (item.discount || 0)), 0)

    // Store the authoritative invoice totals in the analysis
    analysis.subtotal = invoiceSubtotal || Math.round(finalSubtotal * 100) / 100
    analysis.totalTax = invoiceTotalTax || Math.round(finalTotalTax * 100) / 100
    analysis.totalAmount = invoiceGrandTotal || Math.round((analysis.subtotal + analysis.totalTax) * 100) / 100

    console.log(`[analyze-invoice] Final totals — Subtotal: ₹${analysis.subtotal}, Tax: ₹${analysis.totalTax}, Grand Total: ₹${analysis.totalAmount}`)
    console.log(`[analyze-invoice] Final item tax sum: ₹${Math.round(finalTotalTax * 100) / 100}, Invoice tax: ₹${invoiceTotalTax}, Match: ${Math.abs(finalTotalTax - invoiceTotalTax) < 1}`)

    // Save invoice file to disk
    let invoiceFileName: string | null = null
    try {
      invoiceFileName = await saveInvoiceFile(invoiceImage, authorizedTenantId)
      console.log('[analyze-invoice] Saved invoice file:', invoiceFileName)
    } catch (saveFileError) {
      console.error('[analyze-invoice] Failed to save invoice file to disk:', saveFileError)
    }

    // Do not auto-save when printed invoice GST cannot be allocated to line items
    // from extracted evidence. Preserve the analysis for manual correction instead.
    if (autoSave && analysis.taxAllocationRequiresReview) {
      return NextResponse.json({
        analysis,
        autoSaved: false,
        invoiceFileName,
        error: 'Invoice GST total was read, but line-level GST could not be reliably assigned. Review each item tax rate before saving.',
      })
    }

    // ===== AUTO-SAVE MODE =====
    if (autoSave && authorizedTenantId && analysis) {
      try {
        const items = (analysis.items || []).map((item: {
          name: string; category?: string; hsn?: string; unit?: string;
          qty?: number; rate?: number; gstPercent?: number; taxAmount?: number;
          mrp?: number; discount?: number;
        }) => {
          const qty = item.qty || 1
          const rate = item.rate || 0
          const discount = item.discount || 0
          const gstPercent = item.gstPercent || 0
          const baseAmount = qty * rate - discount
          // Use extracted taxAmount if available, otherwise calculate from gstPercent
          const taxAmt = (item.taxAmount && item.taxAmount > 0)
            ? item.taxAmount
            : baseAmount * (gstPercent / 100)

          return {
            name: item.name || '',
            category: item.category || '',
            hsn: item.hsn || '',
            unit: item.unit || 'PCS',
            qty,
            rate,
            taxes: [{ name: 'GST', percent: gstPercent, percentOn: 'Amount', amount: Math.round(taxAmt * 100) / 100 }],
            mrp: item.mrp || 0,
            discount,
            amount: Math.round(baseAmount * 100) / 100,
            totalTax: Math.round(taxAmt * 100) / 100,
            total: Math.round((baseAmount + taxAmt) * 100) / 100,
          }
        })

        // Use INVOICE PRINTED TOTALS for the purchase record (not recalculated)
        const subtotal = analysis.subtotal || items.reduce((s: number, i: any) => s + i.amount, 0)
        const gstAmount = analysis.totalTax || items.reduce((s: number, i: any) => s + i.totalTax, 0)
        const totalAmount = analysis.totalAmount || (subtotal + gstAmount)

        const invoiceNumber = String(analysis.invoiceNumber || `PUR-${Date.now().toString().slice(-6)}`).trim()
        const purchaseDate = analysis.date && !Number.isNaN(new Date(analysis.date).getTime())
          ? new Date(analysis.date)
          : new Date()
        const partyName = String(analysis.supplierName || 'Unknown Supplier').trim() || 'Unknown Supplier'
        const supplierGstKey = String(analysis.supplierGST || '').replace(/\s+/g, '').toUpperCase()
        const financialYearStartYear = purchaseDate.getUTCMonth() >= 3
          ? purchaseDate.getUTCFullYear()
          : purchaseDate.getUTCFullYear() - 1
        const financialYearStart = new Date(Date.UTC(financialYearStartYear, 3, 1))
        const financialYearEnd = new Date(Date.UTC(financialYearStartYear + 1, 3, 1))
        const supplierIdentityFilter = supplierGstKey
          ? {
              OR: [
                { partyGst: { equals: supplierGstKey, mode: 'insensitive' as const } },
                {
                  AND: [
                    { partyGst: null },
                    { partyName: { equals: partyName, mode: 'insensitive' as const } },
                  ],
                },
              ],
            }
          : { partyName: { equals: partyName, mode: 'insensitive' as const } }
        const isCashPurchase = partyName.trim().toLowerCase() === 'cash'
        const amountPaid = isCashPurchase ? roundTo2(totalAmount) : 0
        const normalizedSubtotal = roundTo2(subtotal)
        const normalizedGstAmount = roundTo2(gstAmount)
        const normalizedTotalAmount = roundTo2(totalAmount)

        // Purchase, stock, supplier sub-ledgers, GL and audit must commit or
        // roll back together. This mirrors the canonical purchase API.
        const { purchase, inventoryUpdates } = await db.$transaction(async (tx) => {
          const duplicatePurchase = await tx.purchase.findFirst({
            where: {
              tenantId: authorizedTenantId,
              isDeleted: false,
              invoiceNumber: { equals: invoiceNumber, mode: 'insensitive' },
              date: { gte: financialYearStart, lt: financialYearEnd },
              ...supplierIdentityFilter,
            },
            select: { id: true },
          })
          if (duplicatePurchase) {
            throw new Error('AI_INVOICE_DUPLICATE: This supplier invoice number already exists in the current financial year. Review the existing purchase before importing again.')
          }

          const purchase = await tx.purchase.create({
            data: {
              tenantId: authorizedTenantId,
              invoiceNumber,
              date: purchaseDate,
              partyName,
              partyAddress: analysis.supplierAddress || null,
              partyGst: analysis.supplierGST || null,
              items: JSON.stringify(items),
              subtotal: normalizedSubtotal,
              gstAmount: normalizedGstAmount,
              totalAmount: normalizedTotalAmount,
              paymentStatus: isCashPurchase ? 'PAID' : 'UNPAID',
              amountPaid,
              notes: 'Auto-created from AI invoice analysis',
              invoiceFile: invoiceFileName,
              createdBy: auth.userId,
            }
          })

          // Load tenant inventory once and keep the snapshot synchronized for
          // duplicate invoice lines. All writes use this transaction client.
          const allItems = await tx.inventoryItem.findMany({
            where: { tenantId: authorizedTenantId, isDeleted: false },
            // Auto-save matching and weighted-average valuation use only these fields.
            select: {
              id: true,
              name: true,
              hsnCode: true,
              itemType: true,
              currentStock: true,
              purchasePrice: true,
              category: true,
              unit: true,
              mrp: true,
              value: true,
            },
          })
          const inventoryUpdates: string[] = []
          for (const item of items) {
            if (!item.name || !item.qty || item.qty <= 0) continue
            if (item.saleItemType === 'SERVICE') continue
            const netUnitCost = getPurchaseLineUnitCost(Number(item.qty), Number(item.rate || 0), Number(item.discount || 0))

            // Prefer an exact product-name match. HSN is only a fallback when
            // it identifies exactly one active item; many unrelated products
            // legitimately share the same HSN chapter/code.
            const normalizedItemName = item.name.trim().toLowerCase()
            const exactNameMatches = allItems.filter(i => i.name.trim().toLowerCase() === normalizedItemName)
            if (exactNameMatches.length > 1) {
              throw new Error(`AI_INVOICE_INVENTORY_AMBIGUOUS: Multiple inventory items match name "${item.name}". Review the product before saving this invoice.`)
            }
            let existingItem = exactNameMatches[0]
            if (!existingItem && item.hsn) {
              const hsnMatches = allItems.filter(i => i.hsnCode === item.hsn)
              if (hsnMatches.length > 1) {
                throw new Error(`AI_INVOICE_INVENTORY_AMBIGUOUS: HSN "${item.hsn}" matches multiple inventory items. Review the product before saving this invoice.`)
              }
              existingItem = hsnMatches[0]
            }

            if (existingItem?.itemType === 'SERVICE') continue
            if (existingItem) {
              const newStock = existingItem.currentStock + item.qty
              const receivedUnitCost = Number(item.rate || 0) > 0 ? netUnitCost : existingItem.purchasePrice
              const weightedValue = (existingItem.currentStock * existingItem.purchasePrice) + (item.qty * receivedUnitCost)
              const purchasePrice = roundTo2(weightedValue / newStock)
              const stockUpdate = await tx.inventoryItem.updateMany({
                where: {
                  id: existingItem.id,
                  tenantId: authorizedTenantId,
                  isDeleted: false,
                  currentStock: existingItem.currentStock,
                },
                data: {
                  currentStock: { increment: item.qty },
                  version: { increment: 1 },
                  value: roundTo2(newStock * purchasePrice),
                  purchasePrice,
                  ...(item.category && !existingItem.category ? { category: item.category } : {}),
                  ...(item.hsn && !existingItem.hsnCode ? { hsnCode: item.hsn } : {}),
                  ...(item.unit && existingItem.unit === 'PCS' && item.unit !== 'PCS' ? { unit: item.unit } : {}),
                  ...(item.mrp && (!existingItem.mrp || existingItem.mrp === 0) ? { mrp: item.mrp } : {}),
                }
              })
              if (stockUpdate.count !== 1) {
                throw new Error(`AI_INVOICE_STOCK_CONFLICT: Inventory item "${item.name}" changed during invoice save. Retry the operation.`)
              }
              existingItem.currentStock = newStock
              existingItem.value = roundTo2(newStock * purchasePrice)
              existingItem.purchasePrice = purchasePrice
              if (item.category && !existingItem.category) existingItem.category = item.category
              if (item.hsn && !existingItem.hsnCode) existingItem.hsnCode = item.hsn
              if (item.unit && existingItem.unit === 'PCS' && item.unit !== 'PCS') existingItem.unit = item.unit
              if (item.mrp && (!existingItem.mrp || existingItem.mrp === 0)) existingItem.mrp = item.mrp
              inventoryUpdates.push(`${item.name}: +${item.qty} ${item.unit} (now ${newStock})`)
            } else {
              const createdItem = await tx.inventoryItem.create({
                data: {
                  tenantId: authorizedTenantId,
                  name: item.name,
                  category: item.category || null,
                  hsnCode: item.hsn || null,
                  unit: item.unit || 'PCS',
                  itemType: 'RAW_MATERIAL',
                  purchasePrice: roundTo2(netUnitCost),
                  salePrice: 0,
                  mrp: item.mrp || null,
                  openingStock: 0,
                  currentStock: item.qty,
                  minStock: 0,
                  gstRate: item.taxes?.[0]?.percent || 0,
                  value: roundTo2(item.qty * roundTo2(netUnitCost)),
                }
              })
              allItems.push(createdItem)
              inventoryUpdates.push(`${item.name}: created with ${item.qty} ${item.unit}`)
            }
          }

          // Keep supplier sub-ledgers aligned with the unpaid purchase balance.
          if (partyName.trim().toLowerCase() !== 'cash') {
            const existingCreditor = await tx.creditor.findFirst({
              where: { tenantId: authorizedTenantId, name: partyName, isDeleted: false }
            })
            if (existingCreditor) {
              const creditorUpdate = await tx.creditor.updateMany({
                where: { id: existingCreditor.id, tenantId: authorizedTenantId, isDeleted: false },
                data: {
                  currentBalance: { increment: normalizedTotalAmount },
                  address: analysis.supplierAddress || undefined,
                  gstNumber: analysis.supplierGST || undefined,
                }
              })
              if (creditorUpdate.count !== 1) {
                throw new Error('AI_INVOICE_LEDGER_CONFLICT: Supplier creditor changed during invoice save')
              }
            } else {
              await tx.creditor.create({
                data: {
                  tenantId: authorizedTenantId,
                  name: partyName,
                  address: analysis.supplierAddress || null,
                  gstNumber: analysis.supplierGST || null,
                  openingBalance: 0,
                  currentBalance: normalizedTotalAmount,
                }
              })
            }

            const existingParty = await tx.party.findFirst({
              where: { tenantId: authorizedTenantId, name: partyName, isDeleted: false }
            })
            if (existingParty) {
              const partyUpdate = await tx.party.updateMany({
                where: { id: existingParty.id, tenantId: authorizedTenantId, isDeleted: false },
                data: {
                  currentBalance: { increment: normalizedTotalAmount },
                  address: analysis.supplierAddress || undefined,
                  gstNumber: analysis.supplierGST || undefined,
                  type: existingParty.type === 'CUSTOMER' ? 'BOTH' : existingParty.type,
                }
              })
              if (partyUpdate.count !== 1) {
                throw new Error('AI_INVOICE_LEDGER_CONFLICT: Supplier party changed during invoice save')
              }
            } else {
              await tx.party.create({
                data: {
                  tenantId: authorizedTenantId,
                  name: partyName,
                  address: analysis.supplierAddress || null,
                  gstNumber: analysis.supplierGST || null,
                  type: 'SUPPLIER',
                  openingBalance: 0,
                  currentBalance: normalizedTotalAmount,
                }
              })
            }
          }

          await postPurchaseJE(tx, authorizedTenantId, auth.userId, {
            id: purchase.id,
            invoiceNumber: purchase.invoiceNumber,
            date: purchase.date,
            partyName: purchase.partyName,
            partyGst: purchase.partyGst,
            subtotal: purchase.subtotal,
            gstAmount: purchase.gstAmount,
            totalAmount: purchase.totalAmount,
            amountPaid: purchase.amountPaid,
            paymentStatus: purchase.paymentStatus,
            items: purchase.items,
          })

          if (purchase.amountPaid > 0) {
            await tx.payment.create({
              data: {
                date: purchase.date,
                partyName: purchase.partyName,
                amount: roundTo2(purchase.amountPaid),
                paymentMode: isCashPurchase ? 'CASH' : 'BANK',
                reference: purchase.invoiceNumber,
                notes: `Payment for purchase ${purchase.invoiceNumber}`,
                tenantId: authorizedTenantId,
              },
            })
          }

          await tx.auditLog.create({
            data: {
              tenantId: authorizedTenantId,
              userId: auth.userId,
              userName: auth.user.name,
              action: 'CREATE',
              entityType: 'Purchase',
              entityId: purchase.id,
              entityName: purchase.invoiceNumber,
              changes: JSON.stringify({
                partyName: purchase.partyName,
                totalAmount: purchase.totalAmount,
                paymentStatus: purchase.paymentStatus,
                source: 'AI_INVOICE_AUTO_SAVE',
              }),
            },
          })

          return { purchase, inventoryUpdates }
        }, { isolationLevel: 'Serializable' })

        // Match normal purchase creation: trigger the tenant Excel backup only
        // after the purchase transaction has committed successfully.
        triggerAutoBackup(authorizedTenantId, 'purchase:create:ai-invoice')

        return NextResponse.json({
          analysis,
          autoSaved: true,
          purchaseId: purchase.id,
          invoiceNumber: purchase.invoiceNumber,
          invoiceFileName,
          inventoryUpdates,
          message: `Purchase ${purchase.invoiceNumber} created & ${inventoryUpdates.length} inventory item(s) updated`
        })
      } catch (saveError) {
        console.error('[analyze-invoice] Auto-save error:', saveError)
        if (saveError instanceof Error && saveError.message.startsWith('AI_INVOICE_DUPLICATE:')) {
          return NextResponse.json({
            analysis,
            autoSaved: false,
            invoiceFileName,
            code: 'DUPLICATE_PURCHASE_INVOICE',
            error: saveError.message.replace(/^AI_INVOICE_DUPLICATE:\s*/, ''),
          }, { status: 409 })
        }
        const saveErrorCode = saveError && typeof saveError === 'object' && 'code' in saveError
          ? String((saveError as { code?: unknown }).code)
          : ''
        if (saveErrorCode === 'P2034') {
          return NextResponse.json({
            analysis,
            autoSaved: false,
            invoiceFileName,
            code: 'PURCHASE_SAVE_CONFLICT',
            error: 'Another purchase or stock update happened at the same time. Refresh and check for an existing invoice before retrying.',
          }, { status: 409 })
        }
        return NextResponse.json({
          analysis,
          autoSaved: false,
          invoiceFileName,
          error: 'Analysis complete but auto-save failed. Please save manually.'
        }, { status: 500 })
      }
    }

    // Default: return analysis for form auto-population (no auto-save)
    return NextResponse.json({ analysis, autoSaved: false, invoiceFileName })
  } catch (error) {
    console.error('[analyze-invoice] Invoice analysis error:', error)
    return NextResponse.json({
      error: 'Invoice analysis failed. Please check the file and try again.',
      code: 'INVOICE_ANALYSIS_FAILED'
    }, { status: 500 })
  }
}
