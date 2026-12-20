'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Bell, Archive, CheckCheck, Loader2, MessageSquare, RefreshCw } from 'lucide-react'
import { useAppStore } from '@/store/app-store'
import { authFetch } from '@/lib/auth-fetch'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type NotificationItem = {
  id: string
  tenantId: string
  type: string
  title: string
  body: string
  link: string | null
  ticketId: string | null
  replyId: string | null
  readAt: string | null
  createdAt: string
}

type InboxResponse = {
  success: boolean
  notifications: NotificationItem[]
  unreadCount: number
  hasMore: boolean
  nextCursor: string | null
}

export function NotificationCenterButton({ collapsed = false, compact = false }: { collapsed?: boolean; compact?: boolean }) {
  const router = useRouter()
  const tenantId = useAppStore((state) => state.tenant?.id)
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<NotificationItem[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadNotifications = useCallback(async (append = false, cursorOverride: string | null = null) => {
    if (!tenantId) {
      setItems([])
      setUnreadCount(0)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ tenantId, limit: '30' })
      if (append && cursorOverride) params.set('cursor', cursorOverride)
      const response = await authFetch(`/api/notifications?${params.toString()}`)
      if (!response.ok) throw new Error(response.status === 403 ? 'You do not have access to this company inbox.' : 'Unable to load notifications.')
      const data = await response.json() as InboxResponse
      if (!data.success || !Array.isArray(data.notifications)) throw new Error('The notification response was invalid.')
      setItems((current) => append ? [...current, ...data.notifications] : data.notifications)
      setUnreadCount(Number.isFinite(data.unreadCount) ? data.unreadCount : 0)
      setHasMore(data.hasMore === true)
      setNextCursor(data.nextCursor || null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.')
    } finally {
      setLoading(false)
    }
  }, [tenantId])

  useEffect(() => {
    void loadNotifications()
    const refresh = () => {
      if (document.visibilityState === 'visible') void loadNotifications()
    }
    const timer = window.setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loadNotifications])

  useEffect(() => {
    if (open) void loadNotifications()
  }, [open, loadNotifications])

  const mutate = async (action: 'read' | 'read-all' | 'archive', notificationIds?: string[]) => {
    if (!tenantId) return
    setUpdatingId(notificationIds?.[0] || action)
    try {
      const response = await authFetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, tenantId, ...(notificationIds ? { notificationIds } : {}) }),
      })
      if (!response.ok) throw new Error('Unable to update notifications.')
      await loadNotifications()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update notifications.')
    } finally {
      setUpdatingId(null)
    }
  }

  const openNotification = async (item: NotificationItem) => {
    if (!item.readAt) await mutate('read', [item.id])
    setOpen(false)
    if (item.link?.startsWith('/') && !item.link.startsWith('//')) router.push(item.link)
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        className={compact ? 'relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-foreground hover:bg-accent hover:text-accent-foreground' : `w-full gap-3 py-2 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground ${collapsed ? 'justify-center px-2' : 'justify-start px-3'}`}
        title={collapsed ? 'Notifications' : undefined}
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
      >
        <span className="relative inline-flex">
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && <span className="absolute -right-2 -top-2 h-2 w-2 rounded-full bg-red-500" />}
        </span>
        {!collapsed && !compact && <span className="flex-1 text-left">Notifications</span>}
        {!collapsed && !compact && unreadCount > 0 && <Badge variant="destructive" className="h-5 min-w-5 justify-center px-1 text-[10px]">{unreadCount > 99 ? '99+' : unreadCount}</Badge>}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 p-0">
          <DialogHeader className="border-b px-5 py-4 pr-12">
            <div className="flex items-center justify-between gap-3">
              <div>
                <DialogTitle>Notification Center</DialogTitle>
                <DialogDescription>Support replies and service alerts for this account.</DialogDescription>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => void loadNotifications()} disabled={loading} aria-label="Refresh notifications">
                  <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void mutate('read-all')} disabled={unreadCount === 0 || updatingId !== null}>
                  <CheckCheck className="mr-1.5 h-4 w-4" /> Mark all read
                </Button>
              </div>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {error && <p role="alert" className="mb-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
            {items.length === 0 && !loading ? (
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-center text-muted-foreground">
                <Bell className="h-8 w-8 opacity-40" />
                <p className="text-sm font-medium">You’re all caught up</p>
                <p className="text-xs">New support replies and important service alerts will appear here.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((item) => (
                  <div key={item.id} className={`rounded-lg border p-3 ${item.readAt ? 'bg-background' : 'bg-muted/50'}`}>
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 rounded-full bg-primary/10 p-2 text-primary"><MessageSquare className="h-4 w-4" /></span>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void openNotification(item)}>
                        <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">{item.title}{!item.readAt && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}</span>
                        <span className="mt-1 block whitespace-pre-wrap break-words text-sm text-muted-foreground">{item.body}</span>
                        <span className="mt-2 block text-[11px] text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</span>
                      </button>
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Archive notification" disabled={updatingId !== null} onClick={() => void mutate('archive', [item.id])}>
                        {updatingId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {loading && items.length === 0 && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>}
            {hasMore && (
              <div className="flex justify-center py-3">
                <Button type="button" variant="outline" size="sm" onClick={() => void loadNotifications(true, nextCursor)} disabled={loading || !nextCursor}>Load older notifications</Button>
              </div>
            )}
          </div>
          <div className="border-t px-5 py-3 text-xs text-muted-foreground">Unread count refreshes every minute while the app is visible.</div>
        </DialogContent>
      </Dialog>
    </>
  )
}
