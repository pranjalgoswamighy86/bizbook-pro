'use client'

/**
 * Credit / Debit Notes Module — v4.138
 * =====================================
 * GST Compliance:
 * - Credit Note: Issued by seller to buyer when reversing a sale
 *   (e.g., goods returned, price adjustment, after 24-hour window)
 * - Debit Note: Issued by buyer to seller when reversing a purchase
 *   (e.g., goods returned to supplier, price adjustment)
 *
 * This module:
 * 1. Lists all sales/purchases that can be reversed
 * 2. Shows source invoices for review; it does not decide statutory eligibility
 * 3. Prints a non-posting draft linked visually to the original invoice
 * 4. Does NOT create a legal note record or post accounting, stock, or GST changes
 */

import { useState, useEffect, useCallback } from 'react'
import { useAppStore, canEdit } from '@/store/app-store'
import { AppHeader } from '@/components/app/header'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatCurrency, formatDate } from '@/lib/formulas'
import { ArrowRightLeft, FileText, Clock, CheckCircle2, AlertCircle, Printer } from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { authFetch } from '@/lib/auth-fetch'

interface SaleRecord {
  id: string
  invoiceNumber: string
  date: string
  partyName: string
  partyGst: string | null
  totalAmount: number
  gstAmount: number
  paymentStatus: string
  einvoiceStatus: string
  einvoiceIrn: string | null
}

// Escape user-controlled values before inserting them into the printable HTML document.
const escapeHtml = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!)

interface PurchaseRecord {
  id: string
  invoiceNumber: string
  date: string
  partyName: string
  partyGst: string | null
  totalAmount: number
  gstAmount: number
  paymentStatus: string
}

export function CreditDebitNotes() {
  const { tenant, user } = useAppStore()
  const { toast } = useToast()
  const [activeTab, setActiveTab] = useState<'credit' | 'debit'>('credit')
  const [sales, setSales] = useState<SaleRecord[]>([])
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([])
  const [loading, setLoading] = useState(true)

  const loadData = useCallback(async () => {
    if (!tenant) return
    setLoading(true)
    try {
      const [salesRes, purRes] = await Promise.all([
        authFetch('/api/sales', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'list', tenantId: tenant.id }),
        }),
        authFetch('/api/purchases', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'list', tenantId: tenant.id }),
        }),
      ])

      if (salesRes.ok) {
        const data = await salesRes.json()
        setSales(data.sales || [])
      }
      if (purRes.ok) {
        const data = await purRes.json()
        setPurchases(data.purchases || [])
      }
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Failed to load data', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }, [tenant])

  useEffect(() => { loadData() }, [loadData])

  const handleGenerateCreditNote = (sale: SaleRecord) => {
    // Generate a printable Credit Note
    const noteNumber = `DRAFT-CN-${escapeHtml(sale.invoiceNumber)}`
    const printWindow = window.open('', '_blank', 'width=800,height=600')
    if (!printWindow) return

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Draft Credit Note - ${noteNumber}</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 20px; max-width: 800px; margin: 0 auto; }
          .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; margin-bottom: 20px; }
          .title { font-size: 24px; font-weight: bold; color: #dc2626; }
          .info { display: flex; justify-content: space-between; margin: 10px 0; font-size: 14px; }
          .info span { display: block; }
          table { width: 100%; border-collapse: collapse; margin: 20px 0; }
          th, td { border: 1px solid #ddd; padding: 8px; text-align: left; font-size: 12px; }
          th { background: #f5f5f5; font-weight: bold; }
          .total { text-align: right; font-weight: bold; font-size: 16px; margin-top: 10px; }
          .footer { margin-top: 30px; border-top: 1px solid #ddd; padding-top: 10px; font-size: 12px; color: #666; }
          .reason { background: #fef3c7; padding: 10px; border-radius: 5px; margin: 10px 0; font-size: 13px; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="title">DRAFT CREDIT NOTE — NOT POSTED</div>
          <div>${escapeHtml(tenant?.name)}</div>
          ${tenant?.gstNumber ? `<div>GSTIN: ${escapeHtml(tenant.gstNumber)}</div>` : ''}
        </div>
        <div class="info">
          <span><strong>Credit Note No:</strong> ${noteNumber}</span>
          <span><strong>Date:</strong> ${formatDate(new Date())}</span>
        </div>
        <div class="info">
          <span><strong>Original Invoice:</strong> ${escapeHtml(sale.invoiceNumber)}</span>
          <span><strong>Invoice Date:</strong> ${formatDate(sale.date)}</span>
        </div>
        <div class="info">
          <span><strong>Party:</strong> ${escapeHtml(sale.partyName)}</span>
          ${sale.partyGst ? `<span><strong>Party GST:</strong> ${escapeHtml(sale.partyGst)}</span>` : ''}
        </div>
        <div class="reason">
          <strong>Reason:</strong> Draft for review in relation to original invoice ${escapeHtml(sale.invoiceNumber)}. Confirm the reason and tax treatment before statutory issuance.
        </div>
        <table>
          <thead>
            <tr><th>Description</th><th>Original Amount</th><th>Reversed Amount</th></tr>
          </thead>
          <tbody>
            <tr><td>Invoice value (inclusive of GST)</td><td>₹${sale.totalAmount.toFixed(2)}</td><td>₹${sale.totalAmount.toFixed(2)}</td></tr>
            <tr><td>GST component (informational; included above)</td><td>₹${sale.gstAmount.toFixed(2)}</td><td>₹${sale.gstAmount.toFixed(2)}</td></tr>
          </tbody>
        </table>
        <div class="total">Total Credit: ₹${sale.totalAmount.toFixed(2)}</div>
        <div class="footer">
          <p>This is a printable draft only. It is not a statutory credit note and has not changed any accounting, inventory, GST, or IRP records.</p>
          <p>${sale.einvoiceIrn ? `Original IRN: ${escapeHtml(sale.einvoiceIrn)}` : ''}</p>
          <br>
          <p>Authorised Signatory: _______________</p>
        </div>
        <script>window.onload = function() { window.print(); }</script>
      </body>
      </html>
    `)
    printWindow.document.close()

    toast({
      title: 'Credit note draft printed',
      description: `${noteNumber} is only a printable draft. No accounting, stock, party-balance, GST-return, or IRP transaction was posted.`,
      duration: 8000,
    })
  }

  const handleGenerateDebitNote = (purchase: PurchaseRecord) => {
    const noteNumber = `DRAFT-DN-${escapeHtml(purchase.invoiceNumber)}`
    const printWindow = window.open('', '_blank', 'width=800,height=600')
    if (!printWindow) return

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Draft Debit Note - ${noteNumber}</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 20px; max-width: 800px; margin: 0 auto; }
          .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; margin-bottom: 20px; }
          .title { font-size: 24px; font-weight: bold; color: #2563eb; }
          .info { display: flex; justify-content: space-between; margin: 10px 0; font-size: 14px; }
          .info span { display: block; }
          table { width: 100%; border-collapse: collapse; margin: 20px 0; }
          th, td { border: 1px solid #ddd; padding: 8px; text-align: left; font-size: 12px; }
          th { background: #f5f5f5; font-weight: bold; }
          .total { text-align: right; font-weight: bold; font-size: 16px; margin-top: 10px; }
          .footer { margin-top: 30px; border-top: 1px solid #ddd; padding-top: 10px; font-size: 12px; color: #666; }
          .reason { background: #dbeafe; padding: 10px; border-radius: 5px; margin: 10px 0; font-size: 13px; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="title">DRAFT DEBIT NOTE — NOT POSTED</div>
          <div>${escapeHtml(tenant?.name)}</div>
          ${tenant?.gstNumber ? `<div>GSTIN: ${escapeHtml(tenant.gstNumber)}</div>` : ''}
        </div>
        <div class="info">
          <span><strong>Debit Note No:</strong> ${noteNumber}</span>
          <span><strong>Date:</strong> ${formatDate(new Date())}</span>
        </div>
        <div class="info">
          <span><strong>Original Invoice:</strong> ${escapeHtml(purchase.invoiceNumber)}</span>
          <span><strong>Invoice Date:</strong> ${formatDate(purchase.date)}</span>
        </div>
        <div class="info">
          <span><strong>Supplier:</strong> ${escapeHtml(purchase.partyName)}</span>
          ${purchase.partyGst ? `<span><strong>Supplier GST:</strong> ${escapeHtml(purchase.partyGst)}</span>` : ''}
        </div>
        <div class="reason">
          <strong>Reason:</strong> Draft for review in relation to original invoice ${escapeHtml(purchase.invoiceNumber)}. Confirm the reason and tax treatment before statutory issuance.
        </div>
        <table>
          <thead>
            <tr><th>Description</th><th>Original Amount</th><th>Reversed Amount</th></tr>
          </thead>
          <tbody>
            <tr><td>Invoice value (inclusive of GST)</td><td>₹${purchase.totalAmount.toFixed(2)}</td><td>₹${purchase.totalAmount.toFixed(2)}</td></tr>
            <tr><td>GST component (informational; included above)</td><td>₹${purchase.gstAmount.toFixed(2)}</td><td>₹${purchase.gstAmount.toFixed(2)}</td></tr>
          </tbody>
        </table>
        <div class="total">Total Debit: ₹${purchase.totalAmount.toFixed(2)}</div>
        <div class="footer">
          <p>This is a printable draft only. It is not a statutory debit note and has not changed any accounting, inventory, GST, or supplier records.</p>
          <br>
          <p>Authorised Signatory: _______________</p>
        </div>
        <script>window.onload = function() { window.print(); }</script>
      </body>
      </html>
    `)
    printWindow.document.close()

    toast({
      title: 'Debit note draft printed',
      description: `${noteNumber} is only a printable draft. No accounting, stock, party-balance, GST-return, or IRP transaction was posted.`,
      duration: 8000,
    })
  }

  return (
    <div>
      <AppHeader title="Credit / Debit Notes" />
      <div className="p-4 sm:p-6 pb-8 space-y-4">
        {/* Info Banner */}
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="text-sm text-amber-800 dark:text-amber-300 space-y-1">
              <p className="font-semibold">GST Rule — Credit/Debit Notes (Section 34)</p>
              <p>This screen prints draft documents only. It does not issue or record a statutory credit/debit note and does not reverse journal entries, stock, party balances, GST returns, or e-invoice records. IRP cancellation eligibility is separate from GST credit/debit-note requirements; verify the applicable rules and acknowledgement details before acting.</p>
            </div>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'credit' | 'debit')}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="credit">
              <FileText className="h-4 w-4 mr-2" />
              Credit Notes (Sales Reversal)
            </TabsTrigger>
            <TabsTrigger value="debit">
              <ArrowRightLeft className="h-4 w-4 mr-2" />
              Debit Notes (Purchase Reversal)
            </TabsTrigger>
          </TabsList>

          {/* Credit Notes Tab */}
          <TabsContent value="credit" className="space-y-4">
            <Card className="border-0 shadow-sm">
              <CardContent className="p-0">
                {loading ? (
                  <div className="text-center py-8 text-muted-foreground">Loading sales...</div>
                ) : sales.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">No sales found.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Invoice #</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead>Customer</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                          <TableHead className="text-right">GST</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sales.map((s) => {
                          const within24h = false
                          return (
                            <TableRow key={s.id}>
                              <TableCell className="font-medium">{s.invoiceNumber}</TableCell>
                              <TableCell className="text-xs">{formatDate(s.date)}</TableCell>
                              <TableCell>{s.partyName}</TableCell>
                              <TableCell className="text-right">{formatCurrency(s.totalAmount, tenant?.currency)}</TableCell>
                              <TableCell className="text-right">{formatCurrency(s.gstAmount, tenant?.currency)}</TableCell>
                              <TableCell>
                                {within24h ? (
                                  <Badge className="bg-emerald-100 text-emerald-700 text-xs">
                                    <Clock className="h-3 w-3 mr-1" /> Draft only
                                  </Badge>
                                ) : (
                                  <Badge className="bg-rose-100 text-rose-700 text-xs">
                                    <AlertCircle className="h-3 w-3 mr-1" /> Draft only
                                  </Badge>
                                )}
                                {s.einvoiceStatus === 'GENERATED' && (
                                  <Badge className="bg-blue-100 text-blue-700 text-xs ml-1">E-Invoice ✓</Badge>
                                )}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-rose-600 border-rose-200 hover:bg-rose-50"
                                  onClick={() => handleGenerateCreditNote(s)}
                                >
                                  <FileText className="h-3.5 w-3.5 mr-1" />
                                  Print draft
                                </Button>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Debit Notes Tab */}
          <TabsContent value="debit" className="space-y-4">
            <Card className="border-0 shadow-sm">
              <CardContent className="p-0">
                {loading ? (
                  <div className="text-center py-8 text-muted-foreground">Loading purchases...</div>
                ) : purchases.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">No purchases found.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Invoice #</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead>Supplier</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                          <TableHead className="text-right">GST</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {purchases.map((p) => {
                          const within24h = false
                          return (
                            <TableRow key={p.id}>
                              <TableCell className="font-medium">{p.invoiceNumber}</TableCell>
                              <TableCell className="text-xs">{formatDate(p.date)}</TableCell>
                              <TableCell>{p.partyName}</TableCell>
                              <TableCell className="text-right">{formatCurrency(p.totalAmount, tenant?.currency)}</TableCell>
                              <TableCell className="text-right">{formatCurrency(p.gstAmount, tenant?.currency)}</TableCell>
                              <TableCell>
                                {within24h ? (
                                  <Badge className="bg-emerald-100 text-emerald-700 text-xs">
                                    <Clock className="h-3 w-3 mr-1" /> Editable
                                  </Badge>
                                ) : (
                                  <Badge className="bg-blue-100 text-blue-700 text-xs">
                                    <AlertCircle className="h-3 w-3 mr-1" /> Draft only
                                  </Badge>
                                )}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-blue-600 border-blue-200 hover:bg-blue-50"
                                  onClick={() => handleGenerateDebitNote(p)}
                                >
                                  <ArrowRightLeft className="h-3.5 w-3.5 mr-1" />
                                  Print draft
                                </Button>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* E-Invoice Info */}
        <Card className="border-0 shadow-sm bg-blue-50 dark:bg-blue-950/30">
          <CardContent className="p-4">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm text-blue-800 dark:text-blue-300">
                <p className="font-semibold">E-Invoice Generation</p>
                <p className="mt-1">To generate an e-Invoice (IRN), go to <strong>Sale Register</strong> → find the sale → click the <FileText className="inline h-3 w-3" /> (FileCheck) icon next to the sale. This appears when the customer has a GST number. The e-Invoice payload is generated in the IRP/INV-01 schema format.</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
