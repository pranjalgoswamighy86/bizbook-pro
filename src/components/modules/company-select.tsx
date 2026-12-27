'use client'

import { useAppStore, type CompanyInfo } from '@/store/app-store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Building2, ChevronRight, Check, ArrowLeft, FileSpreadsheet, HelpCircle } from 'lucide-react'
import { useState, useEffect } from 'react'
import { useToast } from '@/hooks/use-toast'
import { BackupImportDialog } from '@/components/modules/backup-import-dialog'
import { HelpModal } from '@/components/app/help-modal' // v4.50: Help on Add Company page
import { onOpenHelpChat } from '@/lib/help-chat-trigger' // v6.17: F1 → AI Support Chat
import { authFetch } from '@/lib/auth-fetch'

export function CompanySelectPage() {
  const { user, companies, tenant, switchCompany, setView } = useAppStore()
  const { toast } = useToast()
  const [showBackupImport, setShowBackupImport] = useState(false)
  const [backupCompanyName, setBackupCompanyName] = useState('')
  const [showHelp, setShowHelp] = useState(false) // v4.50: Help modal state
  // v6.17: Initial tab for the Help modal. F1 / "AI Support Chat" menu
  // action opens the modal directly on the 'chat' tab.
  const [helpInitialTab, setHelpInitialTab] = useState<'faq' | 'guides' | 'chat' | 'management'>('faq')

  // v6.17: Listen for global "open help chat" events (F1, Electron menu).
  // On the company-select screen, opens the HelpModal directly on the AI Support Chat tab.
  useEffect(() => {
    const unsubscribe = onOpenHelpChat(() => {
      setHelpInitialTab('chat')
      setShowHelp(true)
    })
    return unsubscribe
  }, [])

  const handleSelectCompany = async (company: CompanyInfo) => {
    try {
      const res = await authFetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'switch-company', userId: user?.id, tenantId: company.tenantId }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast({ title: 'Error', description: data.error, variant: 'destructive' })
        return
      }
      switchCompany(data.tenant)
      toast({ title: 'Company Switched', description: `Now working with ${company.name}` })

      // Auto-open backup import dialog with storage access popup after switching company
      setBackupCompanyName(company.name)
      setShowBackupImport(true)
    } catch {
      toast({ title: 'Error', description: 'Failed to switch company', variant: 'destructive' })
    }
  }

  // Listen for close event from BackupImportDialog
  useEffect(() => {
    const handleClose = () => setShowBackupImport(false)
    window.addEventListener('close-backup-import', handleClose)
    return () => window.removeEventListener('close-backup-import', handleClose)
  }, [])

  const isCurrentCompany = (companyTenantId: string) => tenant?.id === companyTenantId

  return (
    <div className="app-fullpage bg-gradient-to-br from-emerald-50 via-white to-teal-50 dark:from-gray-950 dark:via-gray-900 dark:to-emerald-950 flex items-center justify-center p-4 overflow-y-auto">
      {/* v4.50: Floating Help button (top-right) — always visible on Add Company page */}
      <button
        onClick={() => setShowHelp(true)}
        className="fixed top-4 right-4 z-50 flex items-center gap-2 px-3 py-2 bg-white/90 hover:bg-white border border-slate-200 rounded-full shadow-lg text-sm font-medium text-slate-700 hover:text-emerald-700 transition-colors backdrop-blur-md"
        title="Help & Support"
        aria-label="Help & Support"
      >
        <HelpCircle className="h-4 w-4" />
        <span className="hidden sm:inline">Help</span>
      </button>

      <div className="w-full max-w-lg">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            <img src="/logo.png" alt="BizBook Pro" className="h-16 w-16 rounded-xl shadow-lg object-contain" />
          </div>
          <h1 className="text-2xl font-bold">Your Companies</h1>
          <p className="text-muted-foreground text-sm mt-1">Welcome back, {user?.name}! Select your company.</p>
        </div>

        <div className="space-y-3">
          {companies.map((company) => (
            <Card
              key={company.tenantId}
              className={`cursor-pointer hover:border-emerald-400 hover:shadow-md transition-all border ${
                isCurrentCompany(company.tenantId)
                  ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30'
                  : 'border-gray-200 dark:border-gray-700'
              }`}
              onClick={() => handleSelectCompany(company)}
            >
              <CardContent className="p-4 flex items-center gap-4">
                <div className="h-10 w-10 rounded-lg bg-emerald-100 dark:bg-emerald-900 flex items-center justify-center flex-shrink-0">
                  <Building2 className="h-5 w-5 text-emerald-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-semibold text-sm truncate">{company.name}</h3>
                  <p className="text-xs text-muted-foreground truncate">
                    {company.tenant.phone && `${company.tenant.phone} · `}
                    {company.tenant.gstNumber && `GST: ${company.tenant.gstNumber} · `}
                    {company.isOwner ? 'Owner' : company.role}
                  </p>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {!isCurrentCompany(company.tenantId) && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950"
                      onClick={(e) => {
                        e.stopPropagation()
                        setBackupCompanyName(company.name)
                        // First switch to the company, then show backup import
                        handleSelectCompany(company)
                      }}
                      title="Import Backup for this company"
                    >
                      <FileSpreadsheet className="h-4 w-4" />
                    </Button>
                  )}
                  {isCurrentCompany(company.tenantId) ? (
                    <div className="flex items-center gap-1 text-emerald-600">
                      <Check className="h-4 w-4" />
                      <span className="text-xs font-medium">Active</span>
                    </div>
                  ) : (
                    <ChevronRight className="h-5 w-5 text-muted-foreground" />
                  )}
                </div>
              </CardContent>
            </Card>
          ))}

          {/* One-identity/one-business rule */}
          <Card className="border-dashed border-2 border-amber-300 bg-amber-50/40 dark:bg-amber-950/20">
            <CardContent className="p-4 flex items-start gap-3 text-amber-700 dark:text-amber-300">
              <Building2 className="h-5 w-5 mt-0.5 flex-shrink-0" />
              <div className="text-left">
                <p className="font-medium text-sm">One mobile number or email is linked to one business</p>
                <p className="text-xs text-muted-foreground mt-1">
                  To add another business, register it with a different mobile number and email address.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Back to Dashboard button — shown when navigating from sidebar */}
        {tenant && (
          <div className="mt-6 text-center">
            <Button
              variant="outline"
              onClick={() => setView('dashboard')}
              className="gap-2"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Dashboard
            </Button>
          </div>
        )}
      </div>

      {/* Backup Import Dialog */}
      <BackupImportDialog
        open={showBackupImport}
        companyName={backupCompanyName}
      />

      {/* v4.50: Help modal — accessible from Add Company page */}
      <HelpModal open={showHelp} onClose={() => setShowHelp(false)} initialTab={helpInitialTab} />
    </div>
  )
}
