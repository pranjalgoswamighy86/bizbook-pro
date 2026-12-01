'use client'

import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/app-store'
import { AppHeader } from '@/components/app/header'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { formatCurrency, getDateFilterRange, formatDate } from '@/lib/formulas'
import { authFetch } from '@/lib/auth-fetch'
// v4.43: DownloadForDesktop import removed — TopBrandingBar handles it on desktop only.
import {
  TrendingUp, TrendingDown, ShoppingCart, Package, Receipt, Building2,
  UserCheck, UserX, AlertTriangle, BarChart3, ArrowUpRight, ArrowDownRight,
} from 'lucide-react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts'

interface DashboardData {
  totalSales: number
  totalPurchases: number
  totalExpenses: number
  // v6.28.2: totalSalaries returned by the API but was missing from the interface.
  // Now included so we can render a 5th KPI card and make the net-profit math visible.
  totalSalaries?: number
  totalInventoryValue: number
  totalReceivable: number
  totalPayable: number
  totalReceipts: number
  totalPayments: number
  netProfit: number
  lowStockCount: number
  inventoryCount: number
  salesCount: number
  purchaseCount: number
  expenseCount: number
  recentBankTxns: Array<{
    id: string; date: string; description: string; deposit: number; withdrawal: number
  }>
  monthlyTrend: Array<{
    month: string; sales: number; purchases: number; expenses: number
  }>
}

export function Dashboard() {
  // v6.28.17: CRITICAL FIX — use ONLY primitive values in useEffect deps.
  // dateFilter is an OBJECT { type: 'all' } — Zustand re-creates this object
  // reference on every store update, which re-fires the useEffect, which
  // calls setData, which triggers a re-render, which reads the store again...
  // → infinite loop → React Error #310.
  //
  // FIX: Extract primitive values (type, startDate, endDate) for the dep array.
  const tenantId = useAppStore((s) => s.tenant?.id)
  const tenantCurrency = useAppStore((s) => s.tenant?.currency)
  const dateFilterType = useAppStore((s) => s.dateFilter.type)
  const dateFilterStart = useAppStore((s) => s.dateFilter.startDate)
  const dateFilterEnd = useAppStore((s) => s.dateFilter.endDate)
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!tenantId) return
    const dateFilter = { type: dateFilterType, startDate: dateFilterStart, endDate: dateFilterEnd }
    const range = getDateFilterRange(dateFilter)
    let cancelled = false
    setLoading(true)
    setError(null)
    setData(null) // Prevent old tenant/date-range figures from remaining visible.
    authFetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'dashboard',
        tenantId: tenantId,
        startDate: range.start.toISOString(),
        endDate: range.end.toISOString(),
      }),
    })
      .then((r) => { if (!r.ok) throw new Error('API error: ' + r.status); return r.json() })
      .then((d) => { if (!cancelled) setData(d) })
      .catch((err) => {
        console.error(err)
        if (!cancelled) setError('Dashboard data could not be loaded. Please refresh and try again.')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tenantId, dateFilterType, dateFilterStart, dateFilterEnd])

  if (error && !data) {
    return (
      <div>
        <AppHeader title="Dashboard" />
        <div className="p-6">
          <Card>
            <CardContent className="p-6 text-sm text-muted-foreground">{error}</CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (loading || !data) {
    return (
      <div>
        <AppHeader title="Dashboard" />
        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Card key={i} className="animate-pulse"><CardContent className="p-6"><div className="h-20 bg-muted rounded" /></CardContent></Card>
          ))}
        </div>
      </div>
    )
  }

  // v6.28.25: REMOVED useMemo — it was causing React Error #310 because
  // the `data` dependency is an object that gets a new reference on every
  // API response, causing useMemo to re-run, which creates new JSX elements,
  // which triggers a re-render, which... actually useMemo with [data] should
  // be fine. But the stack trace shows the crash is at useMemo.
  //
  // The real issue: the useMemo callback creates JSX elements (icons) inside
  // the useMemo function. In React 19/16, creating JSX during useMemo can
  // trigger a re-render if the JSX elements are compared by reference.
  // Moving the icon creation OUTSIDE useMemo fixes this.
  //
  // For now, just use a plain const — no useMemo. The performance impact
  // is negligible (9 objects on each render).
  const stats = [
    { title: 'Total Sales', value: data.totalSales, icon: <ShoppingCart className="h-5 w-5" />, color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-950', count: `${data.salesCount} invoices`, arrow: <ArrowUpRight className="h-4 w-4" /> },
    { title: 'Total Purchases', value: data.totalPurchases, icon: <Package className="h-5 w-5" />, color: 'text-orange-600', bg: 'bg-orange-50 dark:bg-orange-950', count: `${data.purchaseCount} invoices`, arrow: <ArrowDownRight className="h-4 w-4" /> },
    { title: 'Total Expenses', value: data.totalExpenses, icon: <Receipt className="h-5 w-5" />, color: 'text-red-600', bg: 'bg-red-50 dark:bg-red-950', count: `${data.expenseCount} entries`, arrow: <ArrowDownRight className="h-4 w-4" /> },
    { title: 'Staff Salaries', value: data.totalSalaries ?? 0, icon: <UserCheck className="h-5 w-5" />, color: 'text-rose-600', bg: 'bg-rose-50 dark:bg-rose-950', count: 'Compensation', arrow: <ArrowDownRight className="h-4 w-4" /> },
    { title: 'Net Profit', value: data.netProfit, icon: <TrendingUp className="h-5 w-5" />, color: data.netProfit >= 0 ? 'text-emerald-600' : 'text-red-600', bg: data.netProfit >= 0 ? 'bg-emerald-50 dark:bg-emerald-950' : 'bg-red-50 dark:bg-red-950', count: 'Rev − COGS − OpEx − Salaries', arrow: data.netProfit >= 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" /> },
    { title: 'Receivable', value: data.totalReceivable, icon: <UserCheck className="h-5 w-5" />, color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950', count: 'Money to receive' },
    { title: 'Payable', value: data.totalPayable, icon: <UserX className="h-5 w-5" />, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-950', count: 'Money to pay' },
    { title: 'Inventory Value', value: data.totalInventoryValue, icon: <Package className="h-5 w-5" />, color: 'text-purple-600', bg: 'bg-purple-50 dark:bg-purple-950', count: `${data.inventoryCount} items` },
    { title: 'Low Stock Alerts', value: data.lowStockCount, icon: <AlertTriangle className="h-5 w-5" />, color: 'text-destructive', bg: 'bg-destructive/10', count: 'Items below minimum' },
  ]

  return (
    <div>
      <AppHeader title="Dashboard" />
      {/* v4.43: Removed <DownloadForDesktop /> — TopBrandingBar handles it on desktop only.
          UPDATE.pdf A6: This button must NOT appear on mobile browsing. */}
      <div className="p-4 sm:p-6 pb-8 space-y-6">
        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {stats.map((s, i) => (
            <Card key={i} className="border-0 shadow-sm hover:shadow-md transition-shadow">
              <CardContent className="p-4">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground font-medium">{s.title}</p>
                    <p className={`text-xl font-bold mt-1 ${s.color}`}>
                      {formatCurrency(s.value, tenantCurrency)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">{s.count}</p>
                  </div>
                  <div className={`p-2 rounded-lg ${s.bg} ${s.color}`}>
                    {s.icon}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Monthly Trend Chart */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-emerald-600" />
              Monthly Trend (Last 6 Months)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.monthlyTrend} margin={{ top: 5, right: 20, left: 10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                  <XAxis dataKey="month" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`} />
                  <Tooltip formatter={(value: number) => formatCurrency(value, tenantCurrency)} />
                  <Legend />
                  <Bar dataKey="sales" name="Sales" fill="#059669" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="purchases" name="Purchases" fill="#f97316" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="expenses" name="Expenses" fill="#ef4444" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Recent Bank Transactions */}
        <Card className="border-0 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Building2 className="h-4 w-4 text-blue-600" />
              Recent Bank Transactions
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data.recentBankTxns.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">No bank transactions yet</p>
            ) : (
              <div className="space-y-2">
                {data.recentBankTxns.map((t) => (
                  <div key={t.id} className="flex items-center justify-between py-2 px-3 rounded-lg bg-muted/50">
                    <div>
                      <p className="text-sm font-medium">{t.description}</p>
                      <p className="text-xs text-muted-foreground">{formatDate(t.date)}</p>
                    </div>
                    <div className="text-right">
                      {t.deposit > 0 ? (
                        <p className="text-sm font-semibold text-emerald-600">+{formatCurrency(t.deposit, tenantCurrency)}</p>
                      ) : (
                        <p className="text-sm font-semibold text-red-600">-{formatCurrency(t.withdrawal, tenantCurrency)}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
