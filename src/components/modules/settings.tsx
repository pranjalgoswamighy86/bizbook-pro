'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useAppStore, canManage, getRoleLabel, type UserRole } from '@/store/app-store'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Settings, Users, Building2, Crown, KeyRound, Loader2, ArrowLeft, Eye, EyeOff, RefreshCw, Database, Info, Trash2, Download, Activity, AlertTriangle, ShieldCheck, Clock } from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { formatDate } from '@/lib/formulas'
import { authFetch } from '@/lib/auth-fetch'
import { APP_VERSION, APP_BUILD_DATE } from '@/lib/version'

interface UserRecord {
  id: string; email: string; name: string; role: string; isActive: boolean; createdAt: string
}

type PasswordResetStep = 'idle' | 'request' | 'verify' | 'done'
type PasswordChangeStep = 'idle' | 'form' | 'done'

export function SettingsPage() {
  const { tenant, user, setTenant, companies } = useAppStore()
  const { toast } = useToast()
  const [users, setUsers] = useState<UserRecord[]>([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [showAddUser, setShowAddUser] = useState(false)
  const [showEditBiz, setShowEditBiz] = useState(false)
  const [showEditUser, setShowEditUser] = useState(false)
  const [editUserTarget, setEditUserTarget] = useState<UserRecord | null>(null)
  const [editUserRole, setEditUserRole] = useState<string>('DATA_ENTRY')
  const [editUserLoading, setEditUserLoading] = useState(false)
  const [newUser, setNewUser] = useState({ name: '', email: '', password: '', role: 'DATA_ENTRY', tenantId: '' })
  // v6.11: Usage Limits state
  const [usageLimits, setUsageLimits] = useState<any[]>([])
  const [usageLimitsLoading, setUsageLimitsLoading] = useState(false)
  const [limitInput, setLimitInput] = useState<Record<string, string>>({}) // userId -> hours string
  // v4.66: Staff Activity state
  const [activityLogs, setActivityLogs] = useState<any[]>([])
  const [activityUsers, setActivityUsers] = useState<Array<{ id: string; name: string | null; email: string }>>([])
  const [activityLoading, setActivityLoading] = useState(false)
  const [activityUser, setActivityUser] = useState('all')
  const [activityType, setActivityType] = useState('all')
  const [activityEntity, setActivityEntity] = useState('all')
  const [activityPage, setActivityPage] = useState(1)
  const [activityTotal, setActivityTotal] = useState(0)
  const activityPageSize = 25
  const [bizForm, setBizForm] = useState({ name: '', address: '', phone: '', email: '', gstNumber: '', panNumber: '', upiId: '' })
  // Per-tenant GST Suvidha Provider configuration. Secrets are write-only.
  const [gspForm, setGspForm] = useState({ gspCode: '', gspClientId: '', gspClientSecret: '', gspUsername: '', gspPassword: '' })
  const [gspConfigured, setGspConfigured] = useState(false)
  const [gspEnv, setGspEnv] = useState('sandbox')
  const [gspLoading, setGspLoading] = useState(false)
  const [gspSaving, setGspSaving] = useState(false)

  useEffect(() => {
    if (!tenant?.id) return
    let active = true
    setGspForm({ gspCode: '', gspClientId: '', gspClientSecret: '', gspUsername: '', gspPassword: '' })
    setGspConfigured(false)
    setGspLoading(true)
    authFetch(`/api/settings/gsp-config?tenantId=${encodeURIComponent(tenant.id)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Unable to load GSP configuration')
        if (active) {
          setGspConfigured(!!data.configured)
          setGspEnv(data.irpEnv || 'sandbox')
        }
      })
      .catch((error) => {
        if (active) toast({ title: 'GSP settings unavailable', description: error.message, variant: 'destructive' })
      })
      .finally(() => { if (active) setGspLoading(false) })
    return () => { active = false }
  }, [tenant?.id, toast])


  // --- About Tab State ---
  const [dbStats, setDbStats] = useState<Record<string, number>>({})
  const [dbPath, setDbPath] = useState('')
  const [tenantCreatedAt, setTenantCreatedAt] = useState('')

  // --- Database Reconciliation State (v6.28.3) ---
  const [reconcileLoading, setReconcileLoading] = useState(false)
  const [reconcileResult, setReconcileResult] = useState<any>(null)
  const [remediateLoading, setRemediateLoading] = useState(false)
  const [remediateResult, setRemediateResult] = useState<any>(null)
  // v6.28.11: Sale JE repair state
  const [repairSaleJEsLoading, setRepairSaleJEsLoading] = useState(false)
  const [repairSaleJEsResult, setRepairSaleJEsResult] = useState<any>(null)
  // --- Invoice Customization State ---
  // v6.27.2: EXPLICIT-SAVE-ONLY MODEL
  // ---------------------------------
  // The local `invoiceSettings` state is a DRAFT — edits made in the form
  // update this draft but are NOT written to the API or to localStorage.
  // The draft is committed to the backend ONLY when the user clicks the
  // explicit "Save Invoice Settings" button (handleSaveInvoiceSettings).
  //
  // If the user navigates away without saving, the component unmounts
  // and the draft is discarded — the next time they open Settings, the
  // form re-syncs from the canonical tenant in the store (which only
  // contains explicitly-saved values). This satisfies the requirement:
  //   "Uncommitted changes on blur or click-away must be discarded."
  //
  // The `savedInvoiceSettingsRef` mirrors the last-known-saved snapshot
  // so we can compute a `isDirty` flag for the UI ("Unsaved changes"
  // badge + "Discard" button).
  const DEFAULT_INVOICE_SETTINGS = {
    showLogoInInvoice: true,
    showQrCode: true,
    showSignatureInInvoice: true,
    invoiceFooterText: '',
    invoiceTemplate: 'classic',
    invoiceColor: '#000000',
  }
  const buildInvoiceSettingsFromTenant = (t: any) => ({
    showLogoInInvoice: t?.showLogoInInvoice !== false,
    showQrCode: t?.showQrCode !== false,
    showSignatureInInvoice: t?.showSignatureInInvoice !== false,
    invoiceFooterText: t?.invoiceFooterText || '',
    invoiceTemplate: t?.invoiceTemplate || 'classic',
    invoiceColor: t?.invoiceColor || '#000000',
  })
  const [invoiceSettings, setInvoiceSettings] = useState(DEFAULT_INVOICE_SETTINGS)
  // Ref holding the last snapshot taken from the tenant in the store.
  // Used to (a) skip no-op useEffect re-syncs that would wipe a dirty
  // draft, and (b) compute the isDirty flag.
  const savedInvoiceSettingsRef = useRef(DEFAULT_INVOICE_SETTINGS)
  const [invoiceSettingsLoading, setInvoiceSettingsLoading] = useState(false)
  const [logoUploading, setLogoUploading] = useState(false)

  // v6.27.2: Hydrate the draft from the tenant in the store. We deliberately
  // do NOT re-run this effect on every tenant change — that would discard
  // in-progress edits whenever the user clicks Save (Save updates the tenant
  // → effect re-fires → draft gets reset, but the values are identical so
  // nothing visible happens). Instead, we hydrate only when the saved
  // snapshot actually differs from what we already have. This keeps the
  // draft stable while the user is editing, and re-syncs cleanly when the
  // tenant genuinely changes (company switch, save, logo upload, etc.).
  useEffect(() => {
    if (!tenant) return
    const next = buildInvoiceSettingsFromTenant(tenant)
    const prev = savedInvoiceSettingsRef.current
    // Shallow-compare every field; only update if something actually changed
    const changed = (Object.keys(next) as (keyof typeof next)[]).some(
      (k) => next[k] !== prev[k]
    )
    if (!changed) return
    savedInvoiceSettingsRef.current = next
    setInvoiceSettings(next)
  }, [tenant])

  // v6.27.2: Compute dirty flag for the UI
  const invoiceSettingsDirty = (Object.keys(invoiceSettings) as (keyof typeof invoiceSettings)[]).some(
    (k) => invoiceSettings[k] !== savedInvoiceSettingsRef.current[k]
  )

  // v6.27.2: Explicit "Discard" — reset draft back to the last-saved snapshot
  const handleDiscardInvoiceSettings = () => {
    setInvoiceSettings(savedInvoiceSettingsRef.current)
    toast({ title: 'Changes discarded', description: 'Reverted to your last saved invoice settings.' })
  }

  // Save all invoice settings at once — ONLY triggered by the Save button
  const handleSaveInvoiceSettings = async () => {
    if (!tenant) return
    setInvoiceSettingsLoading(true)
    try {
      const res = await authFetch('/api/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          id: tenant.id,
          tenantId: tenant.id,
          data: invoiceSettings,
        }),
      })
      if (res.ok) {
        const data = await res.json()
        // The API returns the FULL updated tenant (with all invoice fields
        // because /api/tenants update whitelists them). setTenant pushes
        // the new tenant into the zustand store + persists it to
        // localStorage, so the saved state survives a page refresh.
        if (data.tenant) setTenant(data.tenant)
        // Update the saved-snapshot ref so the dirty flag clears
        savedInvoiceSettingsRef.current = buildInvoiceSettingsFromTenant(data.tenant || tenant)
        toast({ title: 'Invoice settings saved', description: 'Your invoice customization will persist after refresh and apply to all printed invoices.' })
      } else {
        toast({ title: 'Save failed', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Save failed', variant: 'destructive' })
    }
    setInvoiceSettingsLoading(false)
  }

  // Upload logo
  const handleLogoUpload = async (file: File) => {
    if (!tenant || !file) return
    if (file.size > 2 * 1024 * 1024) {
      toast({ title: 'File too large', description: 'Maximum 2MB.', variant: 'destructive' })
      return
    }
    setLogoUploading(true)
    const reader = new FileReader()
    reader.onload = async () => {
      const base64 = reader.result as string
      try {
        const res = await authFetch('/api/upload-logo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tenantId: tenant.id, logoBase64: base64 }),
        })
        if (res.ok) {
          const data = await res.json()
          // Re-fetch tenant to get the updated logoUrl
          const tenantRes = await authFetch('/api/tenants', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'get', id: tenant.id, tenantId: tenant.id }),
          })
          if (tenantRes.ok) {
            const tenantData = await tenantRes.json()
            if (tenantData.tenant) setTenant(tenantData.tenant)
          }
          toast({ title: 'Logo uploaded', description: `Compressed to ${data.sizeKB}KB. Saved permanently.` })
        } else {
          toast({ title: 'Upload failed', variant: 'destructive' })
        }
      } catch {
        toast({ title: 'Upload failed', variant: 'destructive' })
      }
      setLogoUploading(false)
    }
    reader.readAsDataURL(file)
  }

  // Remove logo
  const handleLogoRemove = async () => {
    if (!tenant) return
    try {
      const res = await authFetch('/api/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update', id: tenant.id, tenantId: tenant.id, data: { logoUrl: null } }),
      })
      if (res.ok) {
        const data = await res.json()
        if (data.tenant) setTenant(data.tenant)
        toast({ title: 'Logo removed', description: 'Saved permanently.' })
      }
    } catch { toast({ title: 'Failed to remove', variant: 'destructive' }) }
  }

  // --- Change Password (know current password) ---
  const [changeStep, setChangeStep] = useState<PasswordChangeStep>('idle')
  const [currentPassword, setCurrentPassword] = useState('')
  const [changeNewPassword, setChangeNewPassword] = useState('')
  const [changeConfirmPassword, setChangeConfirmPassword] = useState('')
  const [changeLoading, setChangeLoading] = useState(false)
  const [changeError, setChangeError] = useState('')
  const [showCurrentPass, setShowCurrentPass] = useState(false)
  const [showNewPass, setShowNewPass] = useState(false)

  // --- Reset Password (forgot password - OTP flow) ---
  const [resetStep, setResetStep] = useState<PasswordResetStep>('idle')
  const [resetIdentifier, setResetIdentifier] = useState('')
  const [resetEmail, setResetEmail] = useState('')
  const [resetOtp, setResetOtp] = useState('')
  const [resetNewPassword, setResetNewPassword] = useState('')
  const [resetConfirmPassword, setResetConfirmPassword] = useState('')
  const [resetLoading, setResetLoading] = useState(false)
  const [resetError, setResetError] = useState('')
  const [otpDeliveryMethod, setOtpDeliveryMethod] = useState<'email' | 'sms' | 'both' | 'failed' | 'unknown'>('unknown')

  // --- Load users function (reusable) ---
  const loadUsers = useCallback(async () => {
    if (!tenant) return
    setUsersLoading(true)
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list-users', tenantId: tenant.id }),
      })
      if (res.ok) {
        const data = await res.json()
        setUsers(data.users || [])
      } else {
        toast({ title: 'Error', description: 'Failed to load users', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Error', description: 'Network error loading users', variant: 'destructive' })
    } finally {
      setUsersLoading(false)
    }
  }, [tenant, toast])

  // v6.11: Load usage limits + per-user hours tracking
  const loadUsageLimits = useCallback(async () => {
    if (!tenant) return
    setUsageLimitsLoading(true)
    try {
      const res = await authFetch('/api/staff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get-usage-limits', tenantId: tenant.id }),
      })
      if (res.ok) {
        const data = await res.json()
        setUsageLimits(data.users || [])
        // Initialize limit input fields
        const inputs: Record<string, string> = {}
        for (const u of data.users || []) {
          inputs[u.userId] = u.maxSecondsPerMonth ? String(Math.floor(u.maxSecondsPerMonth / 3600)) : ''
        }
        setLimitInput(inputs)
      }
    } catch {
      toast({ title: 'Error', description: 'Failed to load usage limits', variant: 'destructive' })
    } finally {
      setUsageLimitsLoading(false)
    }
  }, [tenant, toast])

  // v6.11: Save usage limit for a user
  const handleSaveLimit = async (userId: string) => {
    if (!tenant) return
    const hoursStr = limitInput[userId] || ''
    const hours = parseInt(hoursStr, 10)
    const maxSeconds = isNaN(hours) || hours <= 0 ? null : hours * 3600

    try {
      const res = await authFetch('/api/staff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-usage-limit', tenantId: tenant.id, targetUserId: userId, maxSecondsPerMonth: maxSeconds }),
      })
      if (res.ok) {
        toast({ title: 'Limit saved', description: maxSeconds ? `Set to ${hours}h/month` : 'Limit removed (unlimited)' })
        loadUsageLimits() // Refresh
      } else {
        const err = await res.json().catch(() => ({}))
        toast({ title: 'Error', description: err.error || 'Failed to save limit', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Error', description: 'Network error', variant: 'destructive' })
    }
  }

  // v4.66: Load staff activity (company-wise, MAIN_ADMIN only)
  const loadActivity = useCallback(async () => {
    if (!tenant) return
    setActivityLoading(true)
    try {
      const body: Record<string, unknown> = { action: 'list', tenantId: tenant.id, page: activityPage, pageSize: activityPageSize }
      if (activityUser !== 'all') body.userId = activityUser
      if (activityType !== 'all') body.actionType = activityType
      if (activityEntity !== 'all') body.entityType = activityEntity

      const res = await authFetch('/api/audit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        const data = await res.json()
        setActivityLogs(data.logs || [])
        setActivityTotal(data.total || 0)
        // Build unique user list from logs
        const userMap = new Map()
        ;(data.logs || []).forEach((log: any) => {
          if (log.userId && !userMap.has(log.userId)) {
            userMap.set(log.userId, { id: log.userId, name: log.userName, email: '' })
          }
        })
        // Merge with users list
        users.forEach(u => {
          if (!userMap.has(u.id)) userMap.set(u.id, { id: u.id, name: u.name, email: u.email })
        })
        setActivityUsers(Array.from(userMap.values()))
      }
    } catch (err) {
      // Silent fail
    } finally {
      setActivityLoading(false)
    }
  }, [tenant, activityPage, activityUser, activityType, activityEntity, users])

  // Load activity when tab is first opened or filters change
  useEffect(() => {
    loadActivity()
  }, [loadActivity])

  // --- Load About tab data ---
  const loadAboutData = useCallback(async () => {
    if (!tenant) return
    try {
      const res = await authFetch('/api/db-admin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stats' }),
      })
      if (res.ok) {
        const data = await res.json()
        setDbStats(data.stats || {})
      }
    } catch {
      console.error('Failed to load DB stats')
    }
    // Fetch tenant creation date and db path from a dedicated endpoint
    try {
      const res = await authFetch('/api/tenants', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get-info', tenantId: tenant.id }),
      })
      if (res.ok) {
        const data = await res.json()
        if (data.createdAt) setTenantCreatedAt(data.createdAt)
        if (data.dbPath) setDbPath(data.dbPath)
      }
    } catch {
      // Fallback
      if (tenant) {
        setDbPath('/home/z/my-project/db/custom.db')
      }
    }
  }, [tenant])

  // v6.28.3: Database Reconciliation — run audit to find calculation discrepancies
  const handleRunReconcile = async () => {
    if (!tenant) return
    setReconcileLoading(true)
    setReconcileResult(null)
    try {
      const res = await authFetch('/api/admin/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'audit', tenantId: tenant.id }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        setReconcileResult(data)
        toast({
          title: 'Audit Complete',
          description: data.summary.totalDiscrepancies === 0
            ? 'No discrepancies found. Database is 100% in sync.'
            : `${data.summary.totalDiscrepancies} discrepancy(ies) found across ${Object.keys(data.summary.stats).length} tables.`,
        })
      } else {
        toast({ title: 'Audit Failed', description: data.error || 'Unknown error', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Audit Failed', description: 'Network error', variant: 'destructive' })
    }
    setReconcileLoading(false)
  }

  // v6.28.3: Database Remediation — fix all identified discrepancies
  const handleRunRemediate = async () => {
    if (!tenant) return
    if (!confirm('This will recalculate mismatched financial records and post missing debtor/creditor opening balances to Opening Balance Equity. Review the audit first; if you already journaled these balances manually, reconcile them before posting. Continue?')) return
    setRemediateLoading(true)
    setRemediateResult(null)
    try {
      const res = await authFetch('/api/admin/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remediate', tenantId: tenant.id, dryRun: false }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        setRemediateResult(data)
        toast({
          title: 'Remediation Complete',
          description: data.message || `${data.fixed} records fixed.`,
        })
        // Re-run audit to verify
        setTimeout(() => handleRunReconcile(), 1000)
      } else {
        toast({ title: 'Remediation Failed', description: data.error || 'Unknown error', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Remediation Failed', description: 'Network error', variant: 'destructive' })
    }
    setRemediateLoading(false)
  }

  // v6.28.11: Repair Sale JEs — fixes corrupted GL entries from the GST back-calculation bug
  const handleRepairSaleJEs = async () => {
    if (!tenant) return
    if (!confirm('This will recalculate and update ALL Sale Journal Entry lines to match the correct GST logic (0% GST = full totalAmount to Sales Revenue). Continue?')) return
    setRepairSaleJEsLoading(true)
    setRepairSaleJEsResult(null)
    try {
      const res = await authFetch('/api/admin/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'repair-sale-jes', tenantId: tenant.id }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        setRepairSaleJEsResult(data)
        toast({
          title: 'GL Repair Complete',
          description: data.message,
        })
        // Re-run audit to verify
        setTimeout(() => handleRunReconcile(), 1000)
      } else {
        toast({ title: 'Repair Failed', description: data.error || 'Unknown error', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Repair Failed', description: 'Network error', variant: 'destructive' })
    }
    setRepairSaleJEsLoading(false)
  }

  useEffect(() => {
    if (!tenant) return
    loadUsers()
    setBizForm({ name: tenant.name, address: tenant.address || '', phone: tenant.phone || '', email: tenant.email || '', gstNumber: tenant.gstNumber || '', panNumber: tenant.panNumber || '', upiId: tenant.upiId || '' })
    loadAboutData()
  }, [tenant, loadUsers, loadAboutData])

  const handleAddUser = async () => {
    if (!tenant) return
    if (!newUser.name.trim() || !newUser.email.trim() || !newUser.password) {
      toast({ title: 'All fields required', description: 'Name, email, and password are required.', variant: 'destructive' })
      return
    }
    // v4.114: Use the selected company's tenantId, or fall back to current tenant
    const targetTenantId = newUser.tenantId || tenant.id
    const res = await authFetch('/api/auth', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add-user', tenantId: targetTenantId, name: newUser.name, email: newUser.email, password: newUser.password, role: newUser.role }),
    })
    if (res.ok) {
      toast({ title: 'User added successfully', description: `${newUser.email} can now log in to the selected company.` })
      setShowAddUser(false)
      setNewUser({ name: '', email: '', password: '', role: 'DATA_ENTRY', tenantId: '' })
      loadUsers() // Refresh users list
    } else {
      const errData = await res.json().catch(() => ({}))
      // v6.7: Handle payment-required error for extra users
      if (errData.code === 'USER_LIMIT_REACHED' && errData.requiresPayment) {
        toast({
          title: 'Payment Required',
          description: `You have ${errData.currentCount} users. Free tier allows 3. Purchase additional ID slots for ₹${errData.costPerId} each to add more users.`,
          variant: 'destructive',
        })
        // TODO: Open payment dialog for purchasing extra ID slots
      } else {
        toast({ title: errData.error || 'Error adding user', description: errData.error || 'Please check the details and try again.', variant: 'destructive' })
      }
    }
  }

  const handleUpdateBiz = async () => {
    if (!tenant) return
    const res = await authFetch('/api/tenants', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update', id: tenant.id, data: bizForm }),
    })
    if (res.ok) {
      const data = await res.json()
      // v4.103: Update the tenant in the store so UPI ID persists without refresh
      if (data.tenant) {
        setTenant(data.tenant)
      } else {
        // Fallback: update from bizForm
        setTenant({ ...tenant, ...bizForm })
      }
      toast({ title: 'Business details updated', description: 'UPI ID and other changes saved.' })
      setShowEditBiz(false)
    } else {
      const err = await res.json().catch(() => ({}))
      toast({ title: 'Error', description: err.error || 'Failed to update', variant: 'destructive' })
    }
  }

  const handleToggleUser = async (userId: string, currentlyActive: boolean) => {
    if (!tenant) {
      toast({ title: 'Error', description: 'No business selected', variant: 'destructive' })
      return
    }
    const newActive = !currentlyActive
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle-user', userId, isActive: newActive, tenantId: tenant.id }),
      })
      if (res.ok) {
        toast({ title: `User ${newActive ? 'activated' : 'deactivated'}` })
        // Update local state immediately for instant UI feedback
        setUsers((prev) => prev.map((u) => u.id === userId ? { ...u, isActive: newActive } : u))
      } else {
        const data = await res.json().catch(() => ({}))
        toast({ title: 'Error', description: data.error || 'Failed to toggle user', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Error', description: 'Network error. Please try again.', variant: 'destructive' })
    }
  }

  // --- v4.119: Delete User (soft-delete — removes access, preserves records) ---
  const handleDeleteUser = async (userId: string, userName: string, userEmail: string) => {
    if (!tenant) {
      toast({ title: 'Error', description: 'No business selected', variant: 'destructive' })
      return
    }
    // Confirm with the user before deleting
    if (!window.confirm(
      `Delete user "${userName}" (${userEmail})?\n\n` +
      `This will:\n` +
      `• Remove their access to this company\n` +
      `• Prevent them from logging in\n` +
      `• Preserve their historical records (sales, purchases, etc.) for audit\n\n` +
      `This action can be undone by an admin via direct database access.\n\n` +
      `Are you sure?`
    )) {
      return
    }
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete-user', userId, tenantId: tenant.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        toast({ title: 'User deleted', description: `${userEmail} can no longer log in.`, duration: 5000 })
        // Remove from local state immediately for instant UI feedback
        setUsers((prev) => prev.filter((u) => u.id !== userId))
      } else {
        toast({ title: 'Error', description: data.error || 'Failed to delete user', variant: 'destructive', duration: 8000 })
      }
    } catch {
      toast({ title: 'Error', description: 'Network error. Please try again.', variant: 'destructive' })
    }
  }

  // --- Edit User Role ---
  const handleOpenEditUser = (u: UserRecord) => {
    setEditUserTarget(u)
    setEditUserRole(u.role)
    setShowEditUser(true)
  }

  const handleEditUser = async () => {
    if (!tenant || !editUserTarget) return
    setEditUserLoading(true)
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'edit-user', userId: editUserTarget.id, role: editUserRole, tenantId: tenant.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        toast({ title: 'User role updated', description: `${editUserTarget.email} is now ${getRoleLabel(editUserRole as UserRole)}` })
        // Update local state
        setUsers((prev) => prev.map((u) => u.id === editUserTarget.id ? { ...u, role: editUserRole } : u))
        setShowEditUser(false)
        setEditUserTarget(null)
      } else {
        toast({ title: 'Error', description: data.error || 'Failed to update user role', variant: 'destructive' })
      }
    } catch {
      toast({ title: 'Error', description: 'Network error. Please try again.', variant: 'destructive' })
    } finally {
      setEditUserLoading(false)
    }
  }

  // --- Change Password Handler ---
  const handleChangePassword = async () => {
    if (!user) return
    if (!currentPassword) {
      setChangeError('Current password is required')
      return
    }
    if (!changeNewPassword || changeNewPassword.length < 6) {
      setChangeError('New password must be at least 6 characters')
      return
    }
    if (changeNewPassword !== changeConfirmPassword) {
      setChangeError('Passwords do not match')
      return
    }
    if (currentPassword === changeNewPassword) {
      setChangeError('New password must be different from current password')
      return
    }
    setChangeLoading(true)
    setChangeError('')
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'change-password',
          userId: user.id,
          currentPassword,
          newPassword: changeNewPassword,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setChangeError(data.error || 'Failed to change password')
        return
      }
      setChangeStep('done')
      toast({ title: 'Password Changed', description: 'Your password has been updated successfully.' })
    } catch {
      setChangeError('Network error. Please try again.')
    } finally {
      setChangeLoading(false)
    }
  }

  const closeChangeDialog = () => {
    setChangeStep('idle')
    setCurrentPassword('')
    setChangeNewPassword('')
    setChangeConfirmPassword('')
    setChangeError('')
    setChangeLoading(false)
    setShowCurrentPass(false)
    setShowNewPass(false)
  }

  // --- Reset Password Handler ---
  const handleSendOtp = async () => {
    if (!resetIdentifier.trim()) {
      setResetError('Please enter your email or phone number')
      return
    }
    setResetLoading(true)
    setResetError('')
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send-otp', identifier: resetIdentifier.trim() }),
      })
      const data = await res.json()
      if (!res.ok) {
        setResetError(data.error || 'Failed to send OTP')
        return
      }
      if (data.sent === false && !data.emailSent && !data.smsSent) {
        setResetError(data.message || 'No account found with this email or phone number.')
        return
      }
      if (data.email) {
        setResetEmail(data.email)
      }
      if (data.emailSent && data.smsSent) {
        setOtpDeliveryMethod('both')
        toast({ title: 'OTP Sent', description: 'OTP sent to your email and registered mobile number.', duration: 8000 })
      } else if (data.emailSent) {
        setOtpDeliveryMethod('email')
        toast({ title: 'OTP Sent to Email', description: 'Check your inbox (and spam folder) for the verification code.', duration: 8000 })
      } else if (data.smsSent) {
        setOtpDeliveryMethod('sms')
        toast({ title: 'OTP Sent via SMS', description: 'OTP sent to your registered mobile number.', duration: 8000 })
      } else {
        setOtpDeliveryMethod('unknown')
        toast({ title: 'OTP Sent', description: 'If an account exists with this email/phone, an OTP has been sent.', duration: 8000 })
      }
      setResetStep('verify')
    } catch {
      setResetError('Network error. Please try again.')
    } finally {
      setResetLoading(false)
    }
  }

  const handleResetPassword = async () => {
    if (!resetOtp.trim()) {
      setResetError('Please enter the OTP')
      return
    }
    if (!resetNewPassword || resetNewPassword.length < 6) {
      setResetError('New password must be at least 6 characters')
      return
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setResetError('Passwords do not match')
      return
    }
    setResetLoading(true)
    setResetError('')
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset-password',
          email: resetEmail,
          otp: resetOtp.trim(),
          newPassword: resetNewPassword,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setResetError(data.error || 'Failed to reset password')
        return
      }
      setResetStep('done')
      toast({ title: 'Password Reset', description: 'Your password has been reset successfully.' })
    } catch {
      setResetError('Network error. Please try again.')
    } finally {
      setResetLoading(false)
    }
  }

  const closeResetDialog = () => {
    setResetStep('idle')
    setResetIdentifier('')
    setResetEmail('')
    setResetOtp('')
    setResetNewPassword('')
    setResetConfirmPassword('')
    setResetError('')
    setResetLoading(false)
    setOtpDeliveryMethod('unknown')
  }


  const handleSaveGspConfig = async () => {
    if (!tenant) return
    const values = Object.values(gspForm)
    if (values.some((value) => !value.trim())) {
      toast({ title: 'All GSP fields are required', variant: 'destructive' })
      return
    }
    setGspSaving(true)
    try {
      const res = await authFetch('/api/settings/gsp-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: tenant.id, ...gspForm, irpEnv: gspEnv }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Unable to save GSP configuration')
      setGspConfigured(!!data.configured)
      setGspForm({ gspCode: '', gspClientId: '', gspClientSecret: '', gspUsername: '', gspPassword: '' })
      toast({ title: 'GSP configuration saved', description: 'Credentials are encrypted before storage.' })
    } catch (error: any) {
      toast({ title: 'GSP configuration failed', description: error?.message || 'Please try again.', variant: 'destructive' })
    } finally {
      setGspSaving(false)
    }
  }

  const handleClearGspConfig = async () => {
    if (!tenant || !window.confirm('Remove this business’s saved GSP credentials?')) return
    setGspSaving(true)
    try {
      const res = await authFetch('/api/settings/gsp-config', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: tenant.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Unable to clear GSP configuration')
      setGspConfigured(false)
      setGspForm({ gspCode: '', gspClientId: '', gspClientSecret: '', gspUsername: '', gspPassword: '' })
      toast({ title: 'GSP credentials removed' })
    } catch (error: any) {
      toast({ title: 'Unable to remove GSP credentials', description: error?.message || 'Please try again.', variant: 'destructive' })
    } finally {
      setGspSaving(false)
    }
  }

  if (!canManage(user?.role || 'VIEW_ONLY')) {
    return (
      <div className="p-6">
        <Card className="border-0 shadow-sm">
          <CardContent className="p-8 text-center">
            <Crown className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <h3 className="text-lg font-semibold">Admin Access Required</h3>
            <p className="text-sm text-muted-foreground">Only Main Admin can access Settings.</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-6 pb-8 space-y-6">
      <h2 className="text-lg font-semibold flex items-center gap-2"><Settings className="h-5 w-5" />Settings</h2>

      <Tabs defaultValue="company" className="space-y-4">
        <div className="w-full overflow-x-auto">
          <TabsList className="inline-flex h-auto w-max min-w-full max-w-3xl justify-start gap-1">
            <TabsTrigger value="company" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Company</TabsTrigger>
            <TabsTrigger value="gsp" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">GST / GSP</TabsTrigger>
            <TabsTrigger value="invoice" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Invoice</TabsTrigger>
            <TabsTrigger value="users" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Users</TabsTrigger>
            <TabsTrigger value="limits" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Usage Limits</TabsTrigger>
            <TabsTrigger value="activity" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Staff Activity</TabsTrigger>
            <TabsTrigger value="data" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">Data</TabsTrigger>
            <TabsTrigger value="about" className="shrink-0 whitespace-nowrap text-xs sm:text-sm">About</TabsTrigger>
          </TabsList>
        </div>

        {/* ==================== Company Profile Tab ==================== */}
        <TabsContent value="company" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm flex items-center gap-2"><Building2 className="h-4 w-4" />Business Details</CardTitle>
                <Button variant="outline" size="sm" onClick={() => setShowEditBiz(true)}>Edit</Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <span className="text-muted-foreground">Name:</span>{' '}
                  <span className="font-medium [overflow-wrap:anywhere]">{tenant?.name}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">Phone:</span>{' '}
                  <span className="font-medium [overflow-wrap:anywhere]">{tenant?.phone || '-'}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">Email:</span>{' '}
                  <span className="font-medium [overflow-wrap:anywhere]">{tenant?.email || '-'}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">GST:</span>{' '}
                  <span className="font-medium [overflow-wrap:anywhere]">{tenant?.gstNumber || '-'}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">Address:</span>{' '}
                  <span className="font-medium [overflow-wrap:anywhere]">{tenant?.address || '-'}</span>
                </div>
                <div className="min-w-0">
                  <span className="text-muted-foreground">Plan:</span>{' '}
                  <Badge className="bg-emerald-600">{tenant?.plan || 'Free'}</Badge>
                </div>
              </div>
              {/* v4.114: Protected Tenant badge — every registered tenant is protected */}
              <div className="mt-3 flex items-start gap-2 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-lg p-2.5">
                <ShieldCheck className="h-4 w-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                <div className="text-xs">
                  <p className="font-semibold text-emerald-800 dark:text-emerald-400">Protected Tenant</p>
                  <p className="text-emerald-700 dark:text-emerald-500 mt-0.5">
                    Your business data is protected. Once registered, your tenant cannot be hard-deleted through any API or UI — all data (sales, purchases, inventory, parties, etc.) is preserved permanently. Use <strong>Settings &gt; Data Management &gt; Download Complete Backup</strong> to export a copy for offline safekeeping.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Password & Security */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><KeyRound className="h-4 w-4" />Password & Security</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="flex-1 bg-muted/50 p-4 rounded-lg">
                  <h4 className="font-medium text-sm mb-1">Change Password</h4>
                  <p className="text-xs text-muted-foreground mb-3">You know your current password and want to change it.</p>
                  <Button size="sm" variant="outline" onClick={() => { setChangeStep('form'); setChangeError('') }}>
                    <KeyRound className="h-3.5 w-3.5 mr-1.5" /> Change Password
                  </Button>
                </div>
                <div className="flex-1 bg-muted/50 p-4 rounded-lg">
                  <h4 className="font-medium text-sm mb-1">Reset Password</h4>
                  <p className="text-xs text-muted-foreground mb-3">You forgot your password and need to reset it via OTP verification.</p>
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => { setResetStep('request'); setResetError('') }}>
                    <KeyRound className="h-3.5 w-3.5 mr-1.5" /> Reset Password
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Role Descriptions */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2"><CardTitle className="text-sm">Access Roles Explained</CardTitle></CardHeader>
            <CardContent>
              <div className="space-y-3 text-sm">
                <div className="flex gap-3 p-2 rounded bg-muted/50"><Badge variant="outline">View Only</Badge><span className="text-muted-foreground">Can only view data. Cannot create, edit, or delete any entries.</span></div>
                <div className="flex gap-3 p-2 rounded bg-muted/50"><Badge variant="outline">Data Entry</Badge><span className="text-muted-foreground">Can create new entries. Cannot edit or delete existing entries.</span></div>
                <div className="flex gap-3 p-2 rounded bg-muted/50"><Badge variant="outline">Junior Admin</Badge><span className="text-muted-foreground">Can create, edit, and correct entries. Cannot manage users or settings.</span></div>
                <div className="flex gap-3 p-2 rounded bg-muted/50"><Badge variant="outline">Main Admin</Badge><span className="text-muted-foreground">Full access. Can manage all data, users, settings, and formulas.</span></div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== Invoice Customization Tab ==================== */}
        <TabsContent value="invoice" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base">Invoice Customization</CardTitle>
              <CardDescription>Customize how your printed invoices look. Upload your company logo and toggle invoice elements. Click Save to persist settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Logo Upload */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Company Logo</Label>
                <p className="text-xs text-muted-foreground">Upload your company logo to display on printed invoices (max 2MB, PNG/JPG). Logo is automatically compressed to ~25KB.</p>
                <div className="flex items-center gap-4">
                  {tenant && (tenant as any).logoUrl ? (
                    <img src={(tenant as any).logoUrl} alt="Logo" className="h-16 w-16 object-contain border rounded" />
                  ) : (
                    <div className="h-16 w-16 border rounded flex items-center justify-center text-xs text-muted-foreground">No logo</div>
                  )}
                  <div className="flex gap-2">
                    <label className="cursor-pointer">
                      <span className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90">
                        {logoUploading ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                        Upload Logo
                      </span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/jpg"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) handleLogoUpload(file)
                        }}
                      />
                    </label>
                    {(tenant as any)?.logoUrl && (
                      <Button variant="outline" size="sm" onClick={handleLogoRemove}>Remove</Button>
                    )}
                  </div>
                </div>
              </div>

              {/* Invoice Toggles */}
              <div className="space-y-3">
                <Label className="text-sm font-medium">Invoice Elements</Label>
                <div className="space-y-2">
                  {[
                    { key: 'showLogoInInvoice' as const, label: 'Show logo on invoice' },
                    { key: 'showQrCode' as const, label: 'Show UPI QR code' },
                    { key: 'showSignatureInInvoice' as const, label: 'Show signature line' },
                  ].map(({ key, label }) => (
                    <label key={key} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={invoiceSettings[key]}
                        onChange={(e) => setInvoiceSettings(prev => ({ ...prev, [key]: e.target.checked }))}
                      />
                      <span className="text-sm">{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Custom Footer Text */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Custom Invoice Footer Text</Label>
                <p className="text-xs text-muted-foreground">Leave empty to use the default footer ("Computer-generated by BizBook Pro...").</p>
                <Input
                  placeholder="e.g. Thank you for your business! · www.yourcompany.com"
                  value={invoiceSettings.invoiceFooterText}
                  onChange={(e) => setInvoiceSettings(prev => ({ ...prev, invoiceFooterText: e.target.value }))}
                />
              </div>

              {/* Invoice Template Selector */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Invoice Template</Label>
                <p className="text-xs text-muted-foreground">Choose the visual style of your printed invoices.</p>
                <Select
                  value={invoiceSettings.invoiceTemplate}
                  onValueChange={(val) => setInvoiceSettings(prev => ({ ...prev, invoiceTemplate: val }))}
                >
                  <SelectTrigger className="w-full max-w-xs">
                    <SelectValue placeholder="Select template" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="classic">Executive (Monospace — black &amp; white)</SelectItem>
                    <SelectItem value="modern">Luxury Tech (Sans-serif — accent top bar)</SelectItem>
                    <SelectItem value="minimal">Minimalist (Ultra-clean — whitespace)</SelectItem>
                    <SelectItem value="corporate">Corporate (Dark header bar — bold)</SelectItem>
                    <SelectItem value="elegant">Creative Studio (Serif — warm accent, centered)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Accent Color */}
              <div className="space-y-2">
                <Label className="text-sm font-medium">Invoice Accent Color</Label>
                <p className="text-xs text-muted-foreground">Custom hex color for invoice headings and borders (leave empty for black).</p>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="h-10 w-14 border rounded cursor-pointer"
                    value={invoiceSettings.invoiceColor}
                    onChange={(e) => setInvoiceSettings(prev => ({ ...prev, invoiceColor: e.target.value }))}
                  />
                  <span className="text-sm text-muted-foreground">{invoiceSettings.invoiceColor}</span>
                </div>
              </div>

              {/* Save / Discard — v6.27.2 explicit-save-only model */}
              <div className="flex items-center justify-between gap-3 pt-2 border-t flex-wrap">
                <div className="text-xs text-muted-foreground flex items-center gap-2">
                  {invoiceSettingsDirty ? (
                    <>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-medium">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        Unsaved changes
                      </span>
                      <span>Click “Save” to persist, or “Discard” to revert. Unsaved edits are lost if you leave this page.</span>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      All changes saved
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    onClick={handleDiscardInvoiceSettings}
                    disabled={!invoiceSettingsDirty || invoiceSettingsLoading}
                    title="Revert form to the last saved values"
                  >
                    Discard
                  </Button>
                  <Button
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={handleSaveInvoiceSettings}
                    disabled={invoiceSettingsLoading || !invoiceSettingsDirty}
                    title={invoiceSettingsDirty ? 'Save invoice customization to the database' : 'Nothing to save'}
                  >
                    {invoiceSettingsLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                    Save Invoice Settings
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== User Management Tab ==================== */}
        <TabsContent value="users" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4" />User Management</CardTitle>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={loadUsers} disabled={usersLoading}>
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${usersLoading ? 'animate-spin' : ''}`} /> Refresh
                  </Button>
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => setShowAddUser(true)}>Add User</Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {usersLoading && users.length === 0 ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
                </div>
              ) : users.length === 0 ? (
                <div className="text-center py-8">
                  <Users className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
                  <p className="text-sm text-muted-foreground">No users found</p>
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 mt-3" onClick={() => setShowAddUser(true)}>Add User</Button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Status</TableHead><TableHead>Created</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {users.map((u) => (
                        <TableRow key={u.id}>
                          <TableCell className="font-medium">{u.name}</TableCell>
                          <TableCell>{u.email}</TableCell>
                          <TableCell><Badge variant="outline">{getRoleLabel(u.role as UserRole)}</Badge></TableCell>
                          <TableCell><Badge variant={u.isActive ? 'default' : 'secondary'} className={u.isActive ? 'bg-emerald-600' : ''}>{u.isActive ? 'Active' : 'Inactive'}</Badge></TableCell>
                          <TableCell className="text-xs text-muted-foreground">{formatDate(u.createdAt)}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              {u.id !== user?.id && (
                                <>
                                  <Button variant="outline" size="sm" onClick={() => handleOpenEditUser(u)}>
                                    Edit
                                  </Button>
                                  <Button variant="outline" size="sm" onClick={() => handleToggleUser(u.id, u.isActive)}>
                                    {u.isActive ? 'Deactivate' : 'Activate'}
                                  </Button>
                                  {/* v4.119: Delete User button — soft-deletes the user */}
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="text-destructive border-destructive/30 hover:bg-destructive/10"
                                    onClick={() => handleDeleteUser(u.id, u.name, u.email)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5 mr-1" />Delete
                                  </Button>
                                </>
                              )}
                              {u.id === user?.id && (
                                <Badge variant="outline" className="text-xs text-muted-foreground">You</Badge>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== Usage Limits Tab (v6.11 — MAIN_ADMIN only) ==================== */}
        <TabsContent value="limits" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Clock className="h-4 w-4" />User Usage Limits & Hours Tracking</CardTitle>
              <p className="text-xs text-muted-foreground">Set monthly hour limits for each user. Track how many hours they've used this month.</p>
            </CardHeader>
            <CardContent className="p-0">
              <div className="p-4 border-b flex items-center justify-between">
                <p className="text-xs text-muted-foreground">Showing all non-view-only users across all companies</p>
                <Button size="sm" variant="outline" onClick={loadUsageLimits} disabled={usageLimitsLoading}>
                  {usageLimitsLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Refresh'}
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th className="text-left p-3 font-medium">User</th>
                      <th className="text-left p-3 font-medium">Role</th>
                      <th className="text-right p-3 font-medium">Used This Month</th>
                      <th className="text-right p-3 font-medium">Monthly Limit (hrs)</th>
                      <th className="text-center p-3 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageLimits.length === 0 && !usageLimitsLoading ? (
                      <tr><td colSpan={5} className="text-center text-muted-foreground py-8">Click "Refresh" to load user usage data</td></tr>
                    ) : usageLimitsLoading ? (
                      <tr><td colSpan={5} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></td></tr>
                    ) : (
                      usageLimits.map((u) => {
                        const usedHours = Math.floor((u.usedThisMonth || 0) / 3600)
                        const usedMins = Math.floor(((u.usedThisMonth || 0) % 3600) / 60)
                        const limitHours = u.maxSecondsPerMonth ? Math.floor(u.maxSecondsPerMonth / 3600) : null
                        const isOverLimit = limitHours !== null && usedHours >= limitHours
                        return (
                          <tr key={u.userId} className="border-b hover:bg-muted/30">
                            <td className="p-3">
                              <div className="font-medium">{u.userName || 'Unknown'}</div>
                              <div className="text-xs text-muted-foreground">{u.email}</div>
                            </td>
                            <td className="p-3">
                              <Badge variant="outline" className="text-xs">
                                {u.role === 'MAIN_ADMIN' ? 'Main Admin' : u.role === 'JUNIOR_ADMIN' ? 'Junior Admin' : u.role === 'DATA_ENTRY' ? 'Data Entry' : u.role}
                              </Badge>
                            </td>
                            <td className="p-3 text-right">
                              <span className={isOverLimit ? 'text-red-600 font-bold' : 'font-medium'}>
                                {usedHours}h {usedMins}m
                              </span>
                              {isOverLimit && <span className="text-xs text-red-600 block">Limit exceeded</span>}
                            </td>
                            <td className="p-3 text-right">
                              <input
                                type="number"
                                min="0"
                                value={limitInput[u.userId] || ''}
                                onChange={(e) => setLimitInput({ ...limitInput, [u.userId]: e.target.value })}
                                placeholder="Unlimited"
                                className="w-20 text-right text-sm border rounded px-2 py-1 bg-background"
                                disabled={u.role === 'MAIN_ADMIN'}
                              />
                              {u.role === 'MAIN_ADMIN' && <span className="text-xs text-muted-foreground block">No limit</span>}
                            </td>
                            <td className="p-3 text-center">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleSaveLimit(u.userId)}
                                disabled={u.role === 'MAIN_ADMIN'}
                                className="text-xs h-7"
                              >
                                Save
                              </Button>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== Staff Activity Tab (v4.66 — MAIN_ADMIN only) ==================== */}
        <TabsContent value="activity" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Activity className="h-4 w-4" />Staff Activity Log</CardTitle>
              <CardDescription>Track all actions performed by staff members in this company</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {/* Filters */}
              <div className="flex flex-wrap gap-2">
                <select
                  value={activityUser}
                  onChange={(e) => { setActivityUser(e.target.value); setActivityPage(1) }}
                  className="text-xs border rounded-md px-2 py-1.5 bg-background"
                >
                  <option value="all">All Staff</option>
                  {activityUsers.map(u => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                </select>
                <select
                  value={activityType}
                  onChange={(e) => { setActivityType(e.target.value); setActivityPage(1) }}
                  className="text-xs border rounded-md px-2 py-1.5 bg-background"
                >
                  <option value="all">All Actions</option>
                  <option value="CREATE">Create</option>
                  <option value="UPDATE">Update</option>
                  <option value="DELETE">Delete</option>
                  <option value="LOGIN">Login</option>
                  <option value="OTP">OTP</option>
                </select>
                <select
                  value={activityEntity}
                  onChange={(e) => { setActivityEntity(e.target.value); setActivityPage(1) }}
                  className="text-xs border rounded-md px-2 py-1.5 bg-background"
                >
                  <option value="all">All Types</option>
                  <option value="Sale">Sales</option>
                  <option value="Purchase">Purchases</option>
                  <option value="Expense">Expenses</option>
                  <option value="InventoryItem">Inventory</option>
                  <option value="Payment">Payments</option>
                  <option value="Receipt">Receipts</option>
                  <option value="Staff">Staff</option>
                  <option value="OTP">OTP</option>
                </select>
                <Button variant="outline" size="sm" onClick={() => { setActivityPage(1); loadActivity() }}>
                  <RefreshCw className="h-3 w-3 mr-1" />Refresh
                </Button>
              </div>

              {/* Stats */}
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-muted/50 p-2 rounded-lg text-center">
                  <p className="text-[10px] text-muted-foreground">Total Actions</p>
                  <p className="text-lg font-bold">{activityTotal}</p>
                </div>
                <div className="bg-muted/50 p-2 rounded-lg text-center">
                  <p className="text-[10px] text-muted-foreground">Staff Members</p>
                  <p className="text-lg font-bold">{activityUsers.length}</p>
                </div>
                <div className="bg-muted/50 p-2 rounded-lg text-center">
                  <p className="text-[10px] text-muted-foreground">Showing</p>
                  <p className="text-lg font-bold">{activityLogs.length}</p>
                </div>
              </div>

              {/* Activity Table */}
              {activityLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
              ) : activityLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No activity recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-xs">Date/Time</TableHead>
                        <TableHead className="text-xs">Staff</TableHead>
                        <TableHead className="text-xs">Action</TableHead>
                        <TableHead className="text-xs">Type</TableHead>
                        <TableHead className="text-xs">Details</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {activityLogs.map((log) => (
                        <TableRow key={log.id}>
                          <TableCell className="text-xs whitespace-nowrap">{new Date(log.createdAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</TableCell>
                          <TableCell className="text-xs">{log.userName || log.userId?.slice(0, 8) || 'System'}</TableCell>
                          <TableCell className="text-xs">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              log.action.includes('CREATE') ? 'bg-emerald-100 text-emerald-700' :
                              log.action.includes('UPDATE') ? 'bg-blue-100 text-blue-700' :
                              log.action.includes('DELETE') ? 'bg-rose-100 text-rose-700' :
                              log.action.includes('OTP') ? 'bg-amber-100 text-amber-700' :
                              'bg-slate-100 text-slate-600'
                            }`}>{log.action}</span>
                          </TableCell>
                          <TableCell className="text-xs">{log.entityType}</TableCell>
                          <TableCell className="text-xs max-w-[200px] truncate" title={log.changes || ''}>{log.entityName || log.changes?.slice(0, 50) || '-'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}

              {/* Pagination */}
              {activityTotal > activityPageSize && (
                <div className="flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">Page {activityPage} of {Math.ceil(activityTotal / activityPageSize)}</p>
                  <div className="flex gap-1">
                    <Button variant="outline" size="sm" disabled={activityPage <= 1} onClick={() => { setActivityPage(p => p - 1); loadActivity() }}>Prev</Button>
                    <Button variant="outline" size="sm" disabled={activityPage >= Math.ceil(activityTotal / activityPageSize)} onClick={() => { setActivityPage(p => p + 1); loadActivity() }}>Next</Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== Data Management Tab ==================== */}
        <TabsContent value="data" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Database className="h-4 w-4" />Data Management</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-rose-50 dark:bg-rose-950/20 p-4 rounded-lg border border-rose-200 dark:border-rose-900">
                  <h4 className="font-medium text-sm mb-1 flex items-center gap-2"><Database className="h-4 w-4 text-rose-600" /> Complete Database Backup</h4>
                  <p className="text-xs text-muted-foreground mb-3">Download a <strong>complete backup of the entire database</strong> (all tables, all records). Keep this safe — if you ever lose access to the server, you can restore the entire software from this file.</p>
                  <Button size="sm" className="bg-rose-600 hover:bg-rose-700" onClick={async () => {
                    try {
                      const res = await authFetch('/api/backup/download')
                      if (res.ok) {
                        const blob = await res.blob()
                        const url = URL.createObjectURL(blob)
                        const a = document.createElement('a')
                        a.href = url
                        a.download = `bizbook_pro_complete_backup_${new Date().toISOString().split('T')[0]}.json`
                        a.click()
                        URL.revokeObjectURL(url)
                        toast({ title: 'Complete Backup Downloaded', description: 'Keep this file safe. It contains your entire database.', duration: 8000 })
                      } else {
                        // Read the error response body for details
                        let errDetail = `Server returned ${res.status} ${res.statusText}`
                        try {
                          const errJson = await res.json()
                          if (errJson?.error) errDetail = errJson.error
                          if (errJson?.details) errDetail += ` — ${errJson.details}`
                        } catch {}
                        toast({
                          title: 'Backup Failed',
                          description: `${errDetail}. Try the Emergency Backup option below.`,
                          variant: 'destructive',
                          duration: 10000,
                        })
                      }
                    } catch (err: any) {
                      toast({
                        title: 'Backup Failed',
                        description: err?.message || 'Network error. Try the Emergency Backup option below.',
                        variant: 'destructive',
                        duration: 10000,
                      })
                    }
                  }}>
                    <Download className="h-3.5 w-3.5 mr-1" /> Download Complete Backup
                  </Button>
                </div>

                {/* v4.109: Emergency Backup — works without a logged-in session */}
                <div className="bg-amber-50 dark:bg-amber-950/20 p-4 rounded-lg border border-amber-300 dark:border-amber-800">
                  <h4 className="font-medium text-sm mb-1 flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" /> Emergency Backup</h4>
                  <p className="text-xs text-muted-foreground mb-3"><strong>Last-resort backup.</strong> Use this if the regular backup above doesn't work, or if you can't log in normally. Opens a separate page where you enter your email + password to download all your data.</p>
                  <Button size="sm" variant="outline" className="border-amber-400 text-amber-700 hover:bg-amber-100 dark:text-amber-400 dark:hover:bg-amber-950/40" onClick={() => {
                    window.open('/emergency-backup.html', '_blank')
                  }}>
                    <Download className="h-3.5 w-3.5 mr-1" /> Open Emergency Backup Page
                  </Button>
                </div>

                <div className="bg-muted/50 p-4 rounded-lg">
                  <h4 className="font-medium text-sm mb-1 flex items-center gap-2"><Download className="h-4 w-4 text-emerald-600" /> Export Data (JSON)</h4>
                  <p className="text-xs text-muted-foreground mb-3">Download business data in JSON format for import into other systems.</p>
                  <Button size="sm" variant="outline" onClick={async () => {
                    if (!tenant) return
                    try {
                      const res = await authFetch('/api/backup', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'json', tenantId: tenant.id }),
                      })
                      if (res.ok) {
                        const data = await res.json()
                        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
                        const url = URL.createObjectURL(blob)
                        const a = document.createElement('a')
                        a.href = url
                        a.download = `${tenant.name.replace(/[^a-zA-Z0-9]/g, '_')}_backup_${new Date().toISOString().slice(0, 10)}.json`
                        a.click()
                        URL.revokeObjectURL(url)
                        toast({ title: 'Backup Downloaded' })
                      } else {
                        toast({ title: 'Export Failed', description: `Server returned ${res.status}`, variant: 'destructive' })
                      }
                    } catch (err: any) {
                      toast({ title: 'Export Failed', description: err?.message || 'Network error', variant: 'destructive' })
                    }
                  }}>
                    <Download className="h-3.5 w-3.5 mr-1" /> Download Backup
                  </Button>
                </div>
                <div className="bg-muted/50 p-4 rounded-lg">
                  <h4 className="font-medium text-sm mb-1 flex items-center gap-2"><Database className="h-4 w-4 text-blue-600" /> Database Stats</h4>
                  <p className="text-xs text-muted-foreground mb-3">View current database statistics and record counts.</p>
                  <Button size="sm" variant="outline" onClick={async () => {
                    try {
                      const res = await authFetch('/api/db-admin', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'stats' }),
                      })
                      if (res.ok) {
                        const data = await res.json()
                        setDbStats(data.stats || {})
                        toast({ title: 'Stats Loaded', description: `${Object.values(data.stats).reduce((a: number, b: unknown) => a + (b as number), 0)} total records` })
                      }
                    } catch {
                      toast({ title: 'Error', description: 'Failed to load stats', variant: 'destructive' })
                    }
                  }}>
                    <RefreshCw className="h-3.5 w-3.5 mr-1" /> Load Stats
                  </Button>
                </div>
              </div>

              {Object.keys(dbStats).length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {Object.entries(dbStats).map(([key, value]) => (
                    <div key={key} className="bg-muted/30 p-3 rounded text-center">
                      <p className="text-xs text-muted-foreground capitalize">{key}</p>
                      <p className="text-lg font-bold">{value as number}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* v6.28.3: Database Reconciliation & Remediation */}
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                Database Reconciliation & Remediation
              </CardTitle>
              <CardDescription className="text-xs">
                Run a full audit of all financial tables to identify calculation discrepancies, then fix them with transaction-safe updates.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRunReconcile}
                  disabled={reconcileLoading || !canManage(user?.role || 'VIEW_ONLY')}
                >
                  {reconcileLoading ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Activity className="h-3.5 w-3.5 mr-1" />}
                  Run Audit
                </Button>
                {reconcileResult && reconcileResult.summary && reconcileResult.summary.totalDiscrepancies > 0 && (
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={handleRunRemediate}
                    disabled={remediateLoading || !canManage(user?.role || 'VIEW_ONLY')}
                  >
                    {remediateLoading ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 mr-1" />}
                    Fix All Discrepancies
                  </Button>
                )}
                {/* v6.28.11: Repair Sale JEs — fixes corrupted GL entries from GST back-calculation bug */}
                <Button
                  size="sm"
                  variant="outline"
                  className="border-blue-300 text-blue-700 hover:bg-blue-50"
                  onClick={handleRepairSaleJEs}
                  disabled={repairSaleJEsLoading || !canManage(user?.role || 'VIEW_ONLY')}
                  title="Recalculates all Sale Journal Entry lines using the correct GST logic (0% GST = full totalAmount to Sales Revenue)"
                >
                  {repairSaleJEsLoading ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Database className="h-3.5 w-3.5 mr-1" />}
                  Repair Sale GL Entries
                </Button>
              </div>

              {/* Repair Sale JEs Results */}
              {repairSaleJEsResult && (
                <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200">
                  <p className="text-sm font-semibold text-blue-700 dark:text-blue-400">
                    {repairSaleJEsResult.message}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Scanned: {repairSaleJEsResult.totalJEsScanned} JEs · Repaired: {repairSaleJEsResult.totalJEsRepaired} · Lines fixed: {repairSaleJEsResult.totalLinesFixed}
                  </p>
                  {repairSaleJEsResult.repairs && repairSaleJEsResult.repairs.length > 0 && (
                    <div className="mt-2 max-h-40 overflow-y-auto space-y-1">
                      {repairSaleJEsResult.repairs.map((r: any, i: number) => (
                        <div key={i} className="text-xs bg-muted/30 p-2 rounded border-l-2 border-blue-400">
                          <span className="font-mono font-medium">{r.invoiceNumber}</span>
                          {r.linesFixed.map((lf: any, j: number) => (
                            <span key={j} className="ml-2 text-muted-foreground">
                              {lf.accountCode}.{lf.field}: ₹{lf.oldValue} → ₹{lf.newValue}
                            </span>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Audit Results */}
              {reconcileResult && reconcileResult.summary && (
                <div className="space-y-3">
                  <div className={`p-3 rounded-lg ${reconcileResult.summary.totalDiscrepancies === 0 ? 'bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200' : 'bg-amber-50 dark:bg-amber-950/30 border border-amber-200'}`}>
                    <p className={`text-sm font-semibold ${reconcileResult.summary.totalDiscrepancies === 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                      {reconcileResult.summary.totalDiscrepancies === 0
                        ? '✓ All financial calculations are 100% in sync'
                        : `${reconcileResult.summary.totalDiscrepancies} discrepancy(ies) found`}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Audited at: {new Date(reconcileResult.summary.generatedAt).toLocaleString()}
                    </p>
                  </div>

                  {/* Per-table stats */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {Object.entries(reconcileResult.summary.stats).map(([table, s]: [string, any]) => (
                      <div key={table} className={`p-2 rounded text-center ${s.flagged > 0 ? 'bg-red-50 dark:bg-red-950/30 border border-red-200' : 'bg-muted/30'}`}>
                        <p className="text-xs text-muted-foreground">{table}</p>
                        <p className="text-sm font-bold">{s.flagged > 0 ? `${s.flagged} flagged` : `${s.total} OK`}</p>
                      </div>
                    ))}
                  </div>

                  {/* Discrepancy details (first 10) */}
                  {reconcileResult.discrepancies && reconcileResult.discrepancies.length > 0 && (
                    <div className="max-h-60 overflow-y-auto space-y-1">
                      {reconcileResult.discrepancies.slice(0, 20).map((d: any, i: number) => (
                        <div key={i} className="text-xs bg-muted/30 p-2 rounded border-l-2 border-amber-400">
                          <span className="font-mono text-muted-foreground">[{d.table}]</span> {d.description}
                          {d.difference !== 0 && (
                            <span className="text-red-600 font-medium ml-1">(diff: ₹{d.difference})</span>
                          )}
                        </div>
                      ))}
                      {reconcileResult.discrepancies.length > 20 && (
                        <p className="text-xs text-muted-foreground text-center pt-1">
                          ... and {reconcileResult.discrepancies.length - 20} more
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Remediation Results */}
              {remediateResult && (
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200">
                  <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                    {remediateResult.message}
                  </p>
                  {remediateResult.fixes && remediateResult.fixes.length > 0 && (
                    <div className="mt-2 max-h-40 overflow-y-auto space-y-1">
                      {remediateResult.fixes.map((f: string, i: number) => (
                        <p key={i} className="text-xs text-muted-foreground">• {f}</p>
                      ))}
                    </div>
                  )}
                  {remediateResult.manualReviewRequired > 0 && (
                    <div className="mt-2 max-h-40 overflow-y-auto space-y-1">
                      <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">Source-level review required</p>
                      {(remediateResult.manualReview || []).map((finding: string, i: number) => (
                        <p key={i} className="text-xs text-muted-foreground">{finding}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== About Tab ==================== */}
        <TabsContent value="about" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Info className="h-4 w-4" />About BizBook Pro</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Application</p>
                    <p className="font-semibold">BizBook Pro</p>
                    <p className="text-xs text-muted-foreground">Multi-tenant Billing, Inventory & Accounting SaaS</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Version</p>
                    <p className="font-semibold">{APP_VERSION}</p>
                    <p className="text-xs text-muted-foreground">Built {APP_BUILD_DATE} · Next.js 16 + Prisma + PostgreSQL</p>
                    <p className="text-[10px] text-muted-foreground mt-1">A Product by Tahigo International</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Company</p>
                    <p className="font-semibold">{tenant?.name || 'N/A'}</p>
                    <p className="text-xs text-muted-foreground">Plan: {tenant?.plan || 'Free'}</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Created</p>
                    <p className="font-semibold">{tenantCreatedAt ? formatDate(tenantCreatedAt) : 'Loading...'}</p>
                    <p className="text-xs text-muted-foreground">Account creation date</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Database</p>
                    <p className="font-semibold text-xs break-all">PostgreSQL</p>
                    <p className="text-xs text-muted-foreground">Storage engine</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded-lg">
                    <p className="text-xs text-muted-foreground">Current User</p>
                    <p className="font-semibold">{user?.name || 'N/A'}</p>
                    <p className="text-xs text-muted-foreground">{user ? getRoleLabel(user.role as UserRole) : ''}</p>
                  </div>
                </div>

                <div className="bg-emerald-50 dark:bg-emerald-950 p-4 rounded-lg mt-4">
                  <h4 className="font-medium text-sm text-emerald-700 dark:text-emerald-300 mb-2">Features</h4>
                  <div className="grid grid-cols-2 gap-2 text-xs text-emerald-600 dark:text-emerald-400">
                    <span>✓ Sale & Purchase Register</span>
                    <span>✓ Inventory Management</span>
                    <span>✓ Bank Statement</span>
                    <span>✓ P&L & Balance Sheet</span>
                    <span>✓ Day Report</span>
                    <span>✓ Staff & Salary</span>
                    <span>✓ GST Reports</span>
                    <span>✓ Batch & Expiry Tracking</span>
                    <span>✓ Price Lists</span>
                    <span>✓ Audit Log</span>
                    <span>✓ Multi-Company Support</span>
                    <span>✓ Data Backup & Restore</span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ==================== Tenant GSP Credentials ==================== */}
        <TabsContent value="gsp" className="space-y-4">
          <Card className="border-0 shadow-sm">
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><ShieldCheck className="h-4 w-4" />GST Portal / GSP Integration</CardTitle>
              <CardDescription>Configure this business’s own authorised GSP credentials. Tahigo International does not use its own GST identity for customer transactions.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <p className="text-sm font-medium">Credential status</p>
                  <p className="text-xs text-muted-foreground">{gspLoading ? 'Checking configuration…' : gspConfigured ? 'Credentials are configured for this business.' : 'No GSP credentials saved for this business.'}</p>
                </div>
                <Badge variant={gspConfigured ? 'default' : 'secondary'}>{gspLoading ? 'Checking' : gspConfigured ? 'Configured' : 'Not configured'}</Badge>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1"><Label>GSP Code</Label><Input value={gspForm.gspCode} onChange={(e) => setGspForm(v => ({ ...v, gspCode: e.target.value }))} placeholder="GSP identifier" autoComplete="off" /></div>
                <div className="space-y-1"><Label>IRP Environment</Label><Select value={gspEnv} onValueChange={setGspEnv}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="sandbox">Sandbox / Testing</SelectItem><SelectItem value="production">Production</SelectItem></SelectContent></Select></div>
                <div className="space-y-1"><Label>GSP Client ID</Label><Input value={gspForm.gspClientId} onChange={(e) => setGspForm(v => ({ ...v, gspClientId: e.target.value }))} autoComplete="off" /></div>
                <div className="space-y-1"><Label>GSP Client Secret</Label><Input type="password" value={gspForm.gspClientSecret} onChange={(e) => setGspForm(v => ({ ...v, gspClientSecret: e.target.value }))} autoComplete="new-password" /></div>
                <div className="space-y-1"><Label>GSP Username</Label><Input value={gspForm.gspUsername} onChange={(e) => setGspForm(v => ({ ...v, gspUsername: e.target.value }))} autoComplete="off" /></div>
                <div className="space-y-1"><Label>GSP Password</Label><Input type="password" value={gspForm.gspPassword} onChange={(e) => setGspForm(v => ({ ...v, gspPassword: e.target.value }))} autoComplete="new-password" /></div>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                Credentials are encrypted with AES-256-GCM before database storage. They are write-only and are never returned to the browser. Use production credentials only after testing with your GSP and confirming your GST registration is eligible for the relevant service.
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={handleSaveGspConfig} disabled={gspSaving || gspLoading}>{gspSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}Save GSP Credentials</Button>
                {gspConfigured && <Button variant="outline" onClick={handleClearGspConfig} disabled={gspSaving}>Remove Credentials</Button>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ==================== Change Password Dialog ==================== */}
      <Dialog open={changeStep !== 'idle'} onOpenChange={(open) => { if (!open) closeChangeDialog() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-emerald-600" />
              Change Password
            </DialogTitle>
          </DialogHeader>

          {changeStep === 'form' && (
            <div className="space-y-4">
              <div>
                <Label htmlFor="current-pass">Current Password</Label>
                <div className="relative">
                  <Input
                    id="current-pass"
                    type={showCurrentPass ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                  />
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setShowCurrentPass(!showCurrentPass)}
                  >
                    {showCurrentPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <Label htmlFor="change-new-pass">New Password</Label>
                <div className="relative">
                  <Input
                    id="change-new-pass"
                    type={showNewPass ? 'text' : 'password'}
                    value={changeNewPassword}
                    onChange={(e) => setChangeNewPassword(e.target.value)}
                    placeholder="Min 6 characters"
                    minLength={6}
                  />
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setShowNewPass(!showNewPass)}
                  >
                    {showNewPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <Label htmlFor="change-confirm-pass">Confirm New Password</Label>
                <Input
                  id="change-confirm-pass"
                  type="password"
                  value={changeConfirmPassword}
                  onChange={(e) => setChangeConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  minLength={6}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleChangePassword() }}
                />
              </div>
              {changeError && <p className="text-sm text-destructive">{changeError}</p>}
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={closeChangeDialog}>Cancel</Button>
                <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleChangePassword} disabled={changeLoading}>
                  {changeLoading ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Changing...</> : 'Change Password'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {changeStep === 'done' && (
            <div className="space-y-4 text-center py-4">
              <div className="mx-auto h-16 w-16 rounded-full bg-emerald-100 dark:bg-emerald-900 flex items-center justify-center">
                <KeyRound className="h-8 w-8 text-emerald-600" />
              </div>
              <h3 className="text-lg font-semibold">Password Changed Successfully</h3>
              <p className="text-sm text-muted-foreground">
                Your password has been updated. Use the new password next time you login.
              </p>
              <Button className="bg-emerald-600 hover:bg-emerald-700 w-full" onClick={closeChangeDialog}>
                Done
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ==================== Reset Password Dialog (OTP Flow) ==================== */}
      <Dialog open={resetStep !== 'idle'} onOpenChange={(open) => { if (!open) closeResetDialog() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-emerald-600" />
              Reset Password
            </DialogTitle>
          </DialogHeader>

          {resetStep === 'request' && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Enter the email address or phone number associated with your account. We will send you a one-time password (OTP) to verify your identity.
              </p>
              <div>
                <Label htmlFor="settings-reset-identifier">Email or Phone Number</Label>
                <Input
                  id="settings-reset-identifier"
                  value={resetIdentifier}
                  onChange={(e) => setResetIdentifier(e.target.value)}
                  placeholder="you@business.com or +91-9876543210"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSendOtp() }}
                />
              </div>
              {resetError && <p className="text-sm text-destructive">{resetError}</p>}
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={closeResetDialog}>Cancel</Button>
                <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleSendOtp} disabled={resetLoading}>
                  {resetLoading ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Sending OTP...</> : 'Send OTP'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {resetStep === 'verify' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 mb-2">
                <button
                  type="button"
                  className="text-sm text-emerald-600 hover:text-emerald-700 font-medium inline-flex items-center gap-1"
                  onClick={() => { setResetStep('request'); setResetError('') }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back
                </button>
              </div>
              {otpDeliveryMethod === 'both' ? (
                <div className="bg-emerald-50 dark:bg-emerald-950 p-3 rounded-lg text-sm">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">OTP sent to email & mobile</p>
                  {resetEmail && (
                    <p className="text-emerald-600 dark:text-emerald-400 text-xs mt-1">
                      Email: {resetEmail.replace(/(.{2})(.*)(@.*)/, '$1***$3')}
                    </p>
                  )}
                </div>
              ) : otpDeliveryMethod === 'email' ? (
                <div className="bg-emerald-50 dark:bg-emerald-950 p-3 rounded-lg text-sm">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">OTP sent to your email</p>
                  {resetEmail && (
                    <p className="text-emerald-600 dark:text-emerald-400 text-xs mt-1">
                      {resetEmail.replace(/(.{2})(.*)(@.*)/, '$1***$3')}
                    </p>
                  )}
                </div>
              ) : otpDeliveryMethod === 'sms' ? (
                <div className="bg-emerald-50 dark:bg-emerald-950 p-3 rounded-lg text-sm">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">OTP sent via SMS</p>
                </div>
              ) : otpDeliveryMethod === 'failed' ? (
                <div className="bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 p-3 rounded-lg text-sm">
                  <p className="font-medium text-red-700 dark:text-red-300">OTP delivery failed</p>
                </div>
              ) : (
                <div className="bg-emerald-50 dark:bg-emerald-950 p-3 rounded-lg text-sm">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">OTP has been sent</p>
                  {resetEmail && (
                    <p className="text-emerald-600 dark:text-emerald-400 text-xs mt-1">
                      For account: {resetEmail.replace(/(.{2})(.*)(@.*)/, '$1***$3')}
                    </p>
                  )}
                </div>
              )}
              <div>
                <Label htmlFor="settings-reset-otp">Enter OTP</Label>
                <Input
                  id="settings-reset-otp"
                  value={resetOtp}
                  onChange={(e) => setResetOtp(e.target.value)}
                  placeholder="6-digit OTP"
                  maxLength={6}
                  className="text-center text-lg tracking-widest font-mono"
                />
              </div>
              <div>
                <Label htmlFor="settings-reset-new-pass">New Password</Label>
                <Input
                  id="settings-reset-new-pass"
                  type="password"
                  value={resetNewPassword}
                  onChange={(e) => setResetNewPassword(e.target.value)}
                  placeholder="Min 6 characters"
                  minLength={6}
                />
              </div>
              <div>
                <Label htmlFor="settings-reset-confirm-pass">Confirm New Password</Label>
                <Input
                  id="settings-reset-confirm-pass"
                  type="password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  minLength={6}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleResetPassword() }}
                />
              </div>
              {resetError && <p className="text-sm text-destructive">{resetError}</p>}
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={closeResetDialog}>Cancel</Button>
                <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleResetPassword} disabled={resetLoading}>
                  {resetLoading ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Resetting...</> : 'Reset Password'}
                </Button>
              </DialogFooter>
            </div>
          )}

          {resetStep === 'done' && (
            <div className="space-y-4 text-center py-4">
              <div className="mx-auto h-16 w-16 rounded-full bg-emerald-100 dark:bg-emerald-900 flex items-center justify-center">
                <KeyRound className="h-8 w-8 text-emerald-600" />
              </div>
              <h3 className="text-lg font-semibold">Password Reset Successfully</h3>
              <p className="text-sm text-muted-foreground">
                Your password has been changed. Use the new password next time you login.
              </p>
              <Button className="bg-emerald-600 hover:bg-emerald-700 w-full" onClick={closeResetDialog}>
                Done
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Add User Dialog */}
      <Dialog open={showAddUser} onOpenChange={setShowAddUser}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add New User</DialogTitle></DialogHeader>
          <div className="space-y-3">
            {/* v4.114: Select Company dropdown — lets MAIN_ADMIN choose which
                company the new user should be added to. Defaults to the
                currently selected company. Only shown if user has 2+ companies. */}
            {companies && companies.length > 1 && (
              <div>
                <Label>Select Company</Label>
                <Select
                  value={newUser.tenantId || tenant?.id || ''}
                  onValueChange={(v) => setNewUser({ ...newUser, tenantId: v })}
                >
                  <SelectTrigger><SelectValue placeholder="Choose company..." /></SelectTrigger>
                  <SelectContent>
                    {companies.map((c) => (
                      <SelectItem key={c.tenantId} value={c.tenantId}>
                        {c.name}{c.tenantId === tenant?.id ? ' (current)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">The user will be added to the selected company.</p>
              </div>
            )}
            <div><Label>Name</Label><Input value={newUser.name} onChange={(e) => setNewUser({ ...newUser, name: e.target.value })} /></div>
            <div><Label>Email</Label><Input type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} /></div>
            <div><Label>Password</Label><Input type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} /></div>
            <div><Label>Role</Label><Select value={newUser.role} onValueChange={(v) => setNewUser({ ...newUser, role: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="VIEW_ONLY">View Only</SelectItem><SelectItem value="DATA_ENTRY">Data Entry</SelectItem><SelectItem value="JUNIOR_ADMIN">Junior Admin</SelectItem></SelectContent></Select></div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setShowAddUser(false)}>Cancel</Button><Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleAddUser}>Add User</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit User Role Dialog */}
      <Dialog open={showEditUser} onOpenChange={(open) => { setShowEditUser(open); if (!open) setEditUserTarget(null) }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit User Role</DialogTitle></DialogHeader>
          {editUserTarget && (
            <div className="space-y-3">
              <div className="bg-muted/50 p-3 rounded-lg">
                <p className="text-sm font-medium">{editUserTarget.name}</p>
                <p className="text-xs text-muted-foreground">{editUserTarget.email}</p>
                <p className="text-xs text-muted-foreground mt-1">Current role: {getRoleLabel(editUserTarget.role as UserRole)}</p>
              </div>
              <div>
                <Label>New Role</Label>
                <Select value={editUserRole} onValueChange={setEditUserRole}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="VIEW_ONLY">View Only — can view reports only</SelectItem>
                    <SelectItem value="DATA_ENTRY">Data Entry — can create new records</SelectItem>
                    <SelectItem value="JUNIOR_ADMIN">Junior Admin — can edit/delete records</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="text-xs text-muted-foreground bg-amber-50 dark:bg-amber-950/30 p-2 rounded border border-amber-200 dark:border-amber-900">
                <strong>Note:</strong> Changing a user's role affects what they can do across all modules.
                {editUserTarget.role === 'MAIN_ADMIN' && ' Demoting a Main Admin will remove their access to Settings.'}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowEditUser(false); setEditUserTarget(null) }}>Cancel</Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleEditUser} disabled={editUserLoading}>
              {editUserLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Business Dialog */}
      <Dialog open={showEditBiz} onOpenChange={setShowEditBiz}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit Business Details</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Business Name</Label><Input value={bizForm.name} onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })} /></div>
            <div><Label>Address</Label><Input value={bizForm.address} onChange={(e) => setBizForm({ ...bizForm, address: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Phone</Label><Input value={bizForm.phone} onChange={(e) => setBizForm({ ...bizForm, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={bizForm.email} onChange={(e) => setBizForm({ ...bizForm, email: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>GST Number</Label><Input value={bizForm.gstNumber} onChange={(e) => setBizForm({ ...bizForm, gstNumber: e.target.value })} /></div>
              <div><Label>PAN Number</Label><Input value={bizForm.panNumber} onChange={(e) => setBizForm({ ...bizForm, panNumber: e.target.value })} /></div>
              <div><Label>UPI ID (for invoice QR)</Label><Input value={bizForm.upiId} onChange={(e) => setBizForm({ ...bizForm, upiId: e.target.value })} placeholder="e.g. business@okhdfcbank" /></div>
            </div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setShowEditBiz(false)}>Cancel</Button><Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleUpdateBiz}>Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
