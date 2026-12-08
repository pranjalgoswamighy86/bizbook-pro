import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth, requireAuthAndTenant, requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'
import { allocateWalletUsage, sumWalletRemainingSeconds } from '@/lib/subscription-wallet'
import { isSystemAdminEmail } from '@/lib/system-admin'
import { createFreeTierGrant, isSubscriptionUsable } from '@/lib/free-tier-policy'

// ============================================================
// Subscription Plans (from the pricing sheet)
// ============================================================
export const PLANS = [
  {
    hours: 50,
    name: '50Hrs Plan',
    mrp: 749,
    discountPercent: 80,
    discountAmount: 150,
    totalSeconds: 180000,
    roleAllocation: { MAIN_ADMIN: 10, JUNIOR_ADMIN: 15, DATA_ENTRY: 25, VIEW_ONLY: 0 },
  },
  {
    hours: 100,
    name: '100Hrs Plan',
    mrp: 1449,
    discountPercent: 85,
    discountAmount: 217,
    totalSeconds: 360000,
    roleAllocation: { MAIN_ADMIN: 20, JUNIOR_ADMIN: 30, DATA_ENTRY: 50, VIEW_ONLY: 0 },
  },
  {
    hours: 200,
    name: '200Hrs Plan',
    mrp: 2849,
    discountPercent: 90,
    discountAmount: 285,
    totalSeconds: 720000,
    roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60, DATA_ENTRY: 100, VIEW_ONLY: 0 },
  },
  {
    hours: 500,
    name: '500Hrs Plan',
    mrp: 7049,
    discountPercent: 93,
    discountAmount: 493,
    totalSeconds: 1440000,
    roleAllocation: { MAIN_ADMIN: 80, JUNIOR_ADMIN: 120, DATA_ENTRY: 200, VIEW_ONLY: 0 },
  },
  {
    hours: 1000,
    name: '1000Hrs Plan',
    mrp: 14049,
    discountPercent: 96,
    discountAmount: 562,
    totalSeconds: 2880000,
    roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60, DATA_ENTRY: 100, VIEW_ONLY: 0 },
  },
] as const

// v4.130: Pricing model constants
// - Default: 3 non-view-only users included with every plan
// - Extra non-view-only user: ₹149 one-time fee
// - Recharge surcharge: 15% added to plan price if tenant has extra non-view-only users
// - View-only users: UNLIMITED (free, not counted toward any limit)
export const DEFAULT_NON_VIEW_ONLY_USERS = 3
export const EXTRA_USER_ONE_TIME_FEE = 149
export const EXTRA_USER_RECHARGE_SURCHARGE_PERCENT = 15

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // ============================================================
    // GET-STATUS — get current subscription for the tenant
    // ============================================================
    if (action === 'get-status') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      // v6.10: TENANT-LEVEL WALLET — find the OWNER's subscription (not this company's)
      // The tenant (owner) has ONE wallet. All companies read from the SAME wallet.
      // If user is in Company B, we find the OWNER's original company (Company A)
      // and read the subscription from THERE.
      const ownerUserTenants = await db.userTenant.findMany({
        where: { userId: access.userId, role: 'MAIN_ADMIN', isOwner: true },
        select: { tenantId: true },
      })
      const allOwnerTenantIds = ownerUserTenants.map(ut => ut.tenantId)

      // Legacy migrations can leave a wallet row on more than one company.
      // Read every owner-company row and present/deduct their combined balance.
      let walletSubscriptions = await db.subscription.findMany({
        where: { tenantId: { in: allOwnerTenantIds.length > 0 ? allOwnerTenantIds : [tenantId] } },
        include: { recharges: { orderBy: { createdAt: 'desc' }, take: 10 } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      let subscription = walletSubscriptions[0] || null

      // If no subscription exists, create ONE free wallet for this tenant.
      // Serialize the global registration count and allocation so simultaneous
      // first-time status requests cannot both receive the same threshold tier.
      if (!subscription) {
        const allocation = await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(684219735::bigint)`
          const existing = await tx.subscription.findUnique({ where: { tenantId }, include: { recharges: true } })
          if (existing) return existing

          const registrationNumber = await tx.user.count()
          const grant = createFreeTierGrant(registrationNumber, new Date())
          const mainAdminHours = Math.floor(grant.hours * 0.2)
          const juniorAdminHours = Math.floor(grant.hours * 0.3)
          const dataEntryHours = grant.hours - mainAdminHours - juniorAdminHours
          return tx.subscription.create({
            data: {
              tenantId, // Create on current company, but all companies read from it
              planHours: grant.hours,
              planName: grant.planName,
              mrp: 0,
              discountPercent: 100,
              discountAmount: 0,
              totalSeconds: grant.totalSeconds,
              remainingSeconds: grant.totalSeconds,
              status: 'ACTIVE',
              startDate: grant.startDate,
              endDate: grant.endDate,
              isFreeTier: true,
              freeTierHours: grant.hours,
              mainAdminHours,
              juniorAdminHours,
              dataEntryHours,
              viewOnlyHours: 0,
            },
            include: { recharges: true },
          })
        })

        subscription = allocation
        walletSubscriptions = [subscription]
        console.log(`[SUBSCRIPTION] Created free tier (${subscription.freeTierHours}Hrs, expires ${subscription.endDate?.toISOString()}) — TENANT WALLET for tenant ${tenantId}`)
      }

      // Expired free-tier balances remain in the ledger for auditability but
      // are excluded from the spendable wallet. Paid and legacy no-expiry
      // subscriptions retain their existing behavior.
      const now = new Date()
      const usableWalletSubscriptions = walletSubscriptions.filter(s => isSubscriptionUsable(s, now))
      const walletRemainingSeconds = sumWalletRemainingSeconds(usableWalletSubscriptions)
      const hasExpiredFreeTier = walletSubscriptions.some(s =>
        s.isFreeTier && s.endDate && s.endDate.getTime() <= now.getTime()
      )
      const walletStatus = walletRemainingSeconds > 0
        ? 'ACTIVE'
        : hasExpiredFreeTier ? 'EXPIRED'
          : walletSubscriptions.some(s => s.status === 'EXPIRED') ? 'EXPIRED' : 'CONVERTED_TO_VIEW_ONLY'
      const walletRecharges = walletSubscriptions.flatMap(s => s.recharges)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 10)

      // v6.6: Count ACTUAL non-view-only users GLOBALLY across ALL companies
      // (reuse allOwnerTenantIds from the wallet lookup above)
      const { rawDb } = await import('@/lib/db-soft-delete')

      // Count ALL UNIQUE non-view-only users across ALL companies
      const allNonViewUserTenants = await rawDb.userTenant.findMany({
        where: {
          tenantId: { in: allOwnerTenantIds.length > 0 ? allOwnerTenantIds : [tenantId] },
          role: { notIn: ['VIEW_ONLY'] },
        },
        select: { userId: true },
        distinct: ['userId'],
      })
      const actualNonViewOnlyCount = allNonViewUserTenants.length
      const DEFAULT_NON_VIEW_ONLY_USERS = 3
      const actualExtraIds = Math.max(0, actualNonViewOnlyCount - DEFAULT_NON_VIEW_ONLY_USERS)
      const hasExtraUsers = actualNonViewOnlyCount > DEFAULT_NON_VIEW_ONLY_USERS

      return NextResponse.json({
        subscription: {
          id: subscription.id,
          planHours: walletSubscriptions.reduce((sum, s) => sum + s.planHours, 0),
          planName: walletSubscriptions.length > 1 ? 'Shared multi-company wallet' : subscription.planName,
          // v6.10: ALL companies see the SAME wallet balance
          remainingHours: Math.floor(walletRemainingSeconds / 3600),
          remainingMinutes: Math.floor((walletRemainingSeconds % 3600) / 60),
          remainingSeconds: walletRemainingSeconds,
          status: walletStatus,
          isFreeTier: walletSubscriptions.every(s => s.isFreeTier),
          freeTierHours: walletSubscriptions.reduce((sum, s) => sum + s.freeTierHours, 0),
          mainAdminHours: walletSubscriptions.reduce((sum, s) => sum + s.mainAdminHours, 0),
          juniorAdminHours: walletSubscriptions.reduce((sum, s) => sum + s.juniorAdminHours, 0),
          dataEntryHours: walletSubscriptions.reduce((sum, s) => sum + s.dataEntryHours, 0),
          viewOnlyHours: walletSubscriptions.reduce((sum, s) => sum + s.viewOnlyHours, 0),
          startDate: walletSubscriptions.reduce((earliest, s) => s.startDate < earliest ? s.startDate : earliest, subscription.startDate).toISOString(),
          endDate: walletSubscriptions.reduce<Date | null>((latest, s) => !s.endDate ? latest : (!latest || s.endDate > latest ? s.endDate : latest), null)?.toISOString() || null,
          extraJuniorAdminSlots: walletSubscriptions.reduce((sum, s) => sum + ((s as any).extraJuniorAdminSlots || 0), 0),
          extraDataEntrySlots: walletSubscriptions.reduce((sum, s) => sum + ((s as any).extraDataEntrySlots || 0), 0),
          maxUsersAllowed: walletSubscriptions.reduce((sum, s) => sum + ((s as any).maxUsersAllowed || 0), 0) || null,
          actualNonViewOnlyCount,
          actualExtraIds,
          hasExtraUsers,
          mrp: walletSubscriptions.reduce((sum, s) => sum + s.mrp, 0),
          includedSlots: {
            mainAdmin: 1,
            juniorAdmin: 1,
            dataEntry: 1,
            viewOnly: 'Unlimited',
          },
        },
        recharges: walletRecharges.map(r => ({
          id: r.id,
          planName: r.planName,
          planHours: r.planHours,
          mrp: r.mrp,
          paymentMode: r.paymentMode,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        })),
        availablePlans: PLANS.map(p => ({
          hours: p.hours,
          name: p.name,
          mrp: p.mrp,
          discountPercent: p.discountPercent,
          discountAmount: p.discountAmount,
          finalPrice: p.discountAmount, // v4.143: discountAmount IS the price customer pays (e.g., ₹150 for 50Hrs)
          totalSeconds: p.totalSeconds,
          roleAllocation: p.roleAllocation,
        })),
      })
    }

    // ============================================================
    // RECHARGE — retired direct-credit endpoint.
    // All paid entitlements must be credited only after server-side
    // Razorpay capture verification in /api/razorpay.
    // ============================================================
    if (action === 'recharge') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      return NextResponse.json(
        { error: 'Direct/manual recharge is disabled. Complete payment through Razorpay checkout.' },
        { status: 410 }
      )
    }

    // ============================================================
    // LOG-USAGE — deduct seconds from POOLED subscription across ALL companies
    // ============================================================
    // v6.5: Hours are now POOLED across all companies owned by the same user.
    // When user A uses hours in Company X, the deduction applies to ALL
    // companies where user A is the owner (MAIN_ADMIN + isOwner).
    // This implements the "universal admin" model where one user's hours
    // are shared across all their companies.
    if (action === 'log-usage') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const secondsUsed = Number(body.secondsUsed)
      // The server-side tenant membership is authoritative; never trust a role
      // supplied by the browser to decide whether usage is billable.
      const userRole = access.role
      if (!Number.isInteger(secondsUsed) || secondsUsed <= 0 || secondsUsed > 600) {
        return NextResponse.json({ error: 'secondsUsed must be a whole number between 1 and 600.' }, { status: 400 })
      }

      if (userRole === 'VIEW_ONLY') {
        return NextResponse.json({ success: true, message: 'View Only users are free' })
      }

      const walletOwnerTenants = await db.userTenant.findMany({
        where: { userId: access.userId, role: 'MAIN_ADMIN', isOwner: true },
        select: { tenantId: true },
      })
      const walletTenantIds = walletOwnerTenants.map(ut => ut.tenantId)
      const walletTenantFilter = { tenantId: { in: walletTenantIds.length > 0 ? walletTenantIds : [tenantId] } }
      const now = new Date()
      const walletSubscriptions = await db.subscription.findMany({
        where: {
          ...walletTenantFilter,
          OR: [
            { isFreeTier: false },
            { isFreeTier: true, endDate: null },
            { isFreeTier: true, endDate: { gt: now } },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })

      if (walletSubscriptions.length === 0) {
        const expiredFreeTierCount = await db.subscription.count({
          where: { ...walletTenantFilter, isFreeTier: true, endDate: { lte: now } },
        })
        if (expiredFreeTierCount > 0) {
          return NextResponse.json({
            error: 'Your free hours have expired. Recharge to continue using paid features.',
            code: 'FREE_TIER_EXPIRED',
          }, { status: 403 })
        }
        return NextResponse.json({ error: 'No subscription found' }, { status: 404 })
      }

      const wasActive = walletSubscriptions.some(s => s.status !== 'CONVERTED_TO_VIEW_ONLY')
      // Consume across every company wallet in a stable order. Conditional
      // decrements prevent balances becoming negative under concurrent requests.
      const finalRemaining = await db.$transaction(async (tx) => {
        let secondsLeft = secondsUsed

        let attempts = 0
        const maxAttempts = Math.max(3, walletSubscriptions.length * 3)
        while (secondsLeft > 0 && attempts < maxAttempts) {
          // Re-read balances after each debit so a concurrent usage request
          // cannot make this request rely on a stale allocation.
          const currentWallets = await tx.subscription.findMany({
            where: { ...walletTenantFilter, OR: [{ isFreeTier: false }, { isFreeTier: true, endDate: null }, { isFreeTier: true, endDate: { gt: now } }] },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, remainingSeconds: true },
          })
          const allocation = allocateWalletUsage(currentWallets, secondsLeft)[0]
          if (!allocation) break

          const changed = await tx.subscription.updateMany({
            where: { id: allocation.id, remainingSeconds: { gte: allocation.secondsToDeduct } },
            data: { remainingSeconds: { decrement: allocation.secondsToDeduct } },
          })
          if (changed.count === 0) {
            attempts += 1
            continue
          }

          secondsLeft -= allocation.secondsToDeduct
          const updated = await tx.subscription.findUnique({
            where: { id: allocation.id },
            select: { remainingSeconds: true },
          })
          const remainingAfter = updated?.remainingSeconds ?? 0
          await tx.usageLog.create({
            data: {
              subscriptionId: allocation.id,
              userId: access.userId,
              userRole,
              secondsUsed: allocation.secondsToDeduct,
              remainingAfter,
            },
          })
          if (remainingAfter === 0) {
            await tx.subscription.updateMany({
              where: { id: allocation.id, remainingSeconds: 0, status: { not: 'CONVERTED_TO_VIEW_ONLY' } },
              data: { status: 'CONVERTED_TO_VIEW_ONLY' },
            })
          }
        }

        // Preserve the activity record even if the shared wallet is exhausted.
        // Only available seconds are debited; the overrun is never made negative.
        if (secondsLeft > 0) {
          await tx.usageLog.create({
            data: {
              subscriptionId: walletSubscriptions[walletSubscriptions.length - 1].id,
              userId: access.userId,
              userRole,
              secondsUsed: secondsLeft,
              remainingAfter: 0,
            },
          })
        }

        const refreshed = await tx.subscription.findMany({
          where: { ...walletTenantFilter, OR: [{ isFreeTier: false }, { isFreeTier: true, endDate: null }, { isFreeTier: true, endDate: { gt: now } }] },
          select: { remainingSeconds: true },
        })
        const combinedRemaining = sumWalletRemainingSeconds(refreshed)
        if (combinedRemaining === 0) {
          await tx.subscription.updateMany({
            where: { ...walletTenantFilter, OR: [{ isFreeTier: false }, { isFreeTier: true, endDate: null }, { isFreeTier: true, endDate: { gt: now } }] },
            data: { status: 'CONVERTED_TO_VIEW_ONLY' },
          })
        }
        return combinedRemaining
      })

      const isNowExhausted = finalRemaining === 0
      const newStatus = isNowExhausted ? 'CONVERTED_TO_VIEW_ONLY' : 'ACTIVE'

      // v6.5: Check usage limit (maxSecondsPerMonth) for this user in this tenant
      const userTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: access.userId, tenantId } },
      })
      if (userTenant?.maxSecondsPerMonth) {
        // Check how much this user has used this month
        const monthStart = new Date()
        monthStart.setDate(1)
        monthStart.setHours(0, 0, 0, 0)

        const monthlyUsage = await db.usageLog.aggregate({
          where: {
            userId: access.userId,
            loggedAt: { gte: monthStart },
          },
          _sum: { secondsUsed: true },
        })

        const totalUsedThisMonth = monthlyUsage._sum.secondsUsed || 0
        if (totalUsedThisMonth >= userTenant.maxSecondsPerMonth) {
          return NextResponse.json({
            error: `Monthly usage limit reached (${Math.floor(userTenant.maxSecondsPerMonth / 3600)} hours). Contact your administrator.`,
            code: 'MONTHLY_LIMIT_REACHED',
            usedSeconds: totalUsedThisMonth,
            maxSeconds: userTenant.maxSecondsPerMonth,
          }, { status: 403 })
        }
      }

      // v6.10: Auto-convert when WALLET is exhausted
      if (isNowExhausted && wasActive) {
        console.log(`[WALLET] Hours exhausted for user ${access.userId}. Auto-converting non-owner users to VIEW_ONLY.`)
        // Convert across ALL companies owned by this user
        for (const wt of walletOwnerTenants) {
          const usersToConvert = await db.userTenant.findMany({
            where: {
              tenantId: wt.tenantId,
              role: { not: 'VIEW_ONLY' },
              isOwner: false,
            },
            select: { userId: true },
          })

          await db.userTenant.updateMany({
            where: {
              tenantId: wt.tenantId,
              role: { not: 'VIEW_ONLY' },
              isOwner: false,
            },
            data: { role: 'VIEW_ONLY' },
          })

          if (usersToConvert.length > 0) {
            await db.user.updateMany({
              where: { id: { in: usersToConvert.map(u => u.userId) } },
              data: { role: 'VIEW_ONLY' },
            })
          }

          // Owner: User.role = VIEW_ONLY, UserTenant.role stays MAIN_ADMIN
          const owner = await db.userTenant.findFirst({
            where: { tenantId: wt.tenantId, isOwner: true },
            select: { userId: true },
          })
          if (owner) {
            await db.user.update({
              where: { id: owner.userId },
              data: { role: 'VIEW_ONLY' },
            })
          }
        }
        // Audit log the auto-conversion
        await db.auditLog.create({
          data: {
            tenantId,
            userId: access.userId,
            userName: access.user.name,
            userRole,
            action: 'UPDATE',
            entityType: 'Subscription',
            entityId: 'pooled',
            entityName: 'Auto-converted to VIEW_ONLY (pooled hours exhausted)',
          },
        })
      }

      return NextResponse.json({
        success: true,
        remainingSeconds: finalRemaining,
        remainingHours: Math.floor(finalRemaining / 3600),
        status: newStatus,
        autoConverted: isNowExhausted && wasActive,
      })
    }

    // ============================================================
    // GET-USAGE-LOGS — main admin can view usage logs
    // ============================================================
    if (action === 'usage-logs') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const subscription = await db.subscription.findUnique({ where: { tenantId } })
      if (!subscription) {
        return NextResponse.json({ logs: [] })
      }

      const logs = await db.usageLog.findMany({
        where: { subscriptionId: subscription.id },
        orderBy: { loggedAt: 'desc' },
        take: 100,
      })

      return NextResponse.json({
        logs: logs.map(l => ({
          id: l.id,
          userRole: l.userRole,
          secondsUsed: l.secondsUsed,
          remainingAfter: l.remainingAfter,
          loggedAt: l.loggedAt.toISOString(),
        })),
      })
    }

    // ============================================================
    // v4.7: ADMIN-LIST-ALL — Super Admin views ALL tenants' subscriptions (Rule 1.4)
    // ============================================================
    if (action === 'admin-list-all') {
      // Platform-wide administration is identity-authorized, not tied to the
      // current workspace's tenant membership or MAIN_ADMIN role.
      const access = await requireAuth(req)
      if (access instanceof NextResponse) return access

      if (!isSystemAdminEmail(access.email)) {
        return NextResponse.json({ error: 'FORBIDDEN — Super Admin only' }, { status: 403 })
      }

      // v4.118: Query ALL tenants (not just those with subscription records).
      // Previously this only queried db.subscription.findMany() which missed any
      // tenant that didn't have a subscription row yet. Now we query tenants
      // first, then LEFT JOIN subscriptions + record counts for a full report.
      const allTenants = await db.tenant.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          plan: true,
          isDeleted: true,
          deletedAt: true,
          createdAt: true,
        },
      })

      // Fetch all subscriptions (for the tenants that have them)
      const allSubs = await db.subscription.findMany({
        where: { tenantId: { in: allTenants.map(t => t.id) } },
      })
      const subMap = new Map(allSubs.map(s => [s.tenantId, s]))

      // Fetch record counts per tenant (sales, purchases, expenses, inventory, parties)
      // Using rawDb to bypass soft-delete filter — we want to see ALL data including soft-deleted
      const { rawDb } = await import('@/lib/db-soft-delete')
      const tenantIds = allTenants.map(t => t.id)

      // Use groupBy to count records per tenant for each table
      const [salesCounts, purchaseCounts, expenseCounts, inventoryCounts, partyCounts, userCounts] = await Promise.all([
        rawDb.sale.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
        rawDb.purchase.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
        rawDb.expense.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
        rawDb.inventoryItem.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
        rawDb.party.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
        rawDb.user.groupBy({ by: ['tenantId'], where: { tenantId: { in: tenantIds } }, _count: { _all: true } }),
      ])

      // Build count maps
      const toCountMap = (rows: Array<{ tenantId: string; _count: { _all: number } }>) => {
        const map = new Map<string, number>()
        for (const r of rows) map.set(r.tenantId, r._count._all)
        return map
      }
      const salesMap = toCountMap(salesCounts as any[])
      const purchaseMap = toCountMap(purchaseCounts as any[])
      const expenseMap = toCountMap(expenseCounts as any[])
      const inventoryMap = toCountMap(inventoryCounts as any[])
      const partyMap = toCountMap(partyCounts as any[])
      const userMap = toCountMap(userCounts as any[])

      return NextResponse.json({
        totalTenants: allTenants.length,
        activeTenants: allTenants.filter(t => !t.isDeleted).length,
        softDeletedTenants: allTenants.filter(t => t.isDeleted).length,
        tenantsWithSubscriptions: allSubs.length,
        subscriptions: allTenants.map(t => {
          const s = subMap.get(t.id)
          return {
            id: s?.id || `tenant-${t.id}`,
            tenantId: t.id,
            tenantName: t.name,
            tenantEmail: t.email || '',
            tenantPhone: t.phone || '',
            tenantPlan: t.plan,
            isDeleted: t.isDeleted,
            deletedAt: t.deletedAt?.toISOString() || null,
            tenantCreatedAt: t.createdAt.toISOString(),
            // Subscription fields (may be null if no subscription record)
            planName: s?.planName || null,
            planHours: s?.planHours || 0,
            remainingSeconds: s?.remainingSeconds || 0,
            remainingHours: s ? Math.floor(s.remainingSeconds / 3600) : 0,
            totalSeconds: s?.totalSeconds || 0,
            status: s?.status || 'NO_SUBSCRIPTION',
            isFreeTier: s?.isFreeTier ?? true,
            freeTierHours: s?.freeTierHours || 100,
            startDate: s?.startDate?.toISOString() || null,
            endDate: s?.endDate?.toISOString() || null,
            maxUsersAllowed: (s as any)?.maxUsersAllowed || null,
            customPlanType: (s as any)?.customPlanType || null,
            // v4.118: Record counts for full tenant report
            recordCounts: {
              users: userMap.get(t.id) || 0,
              sales: salesMap.get(t.id) || 0,
              purchases: purchaseMap.get(t.id) || 0,
              expenses: expenseMap.get(t.id) || 0,
              inventory: inventoryMap.get(t.id) || 0,
              parties: partyMap.get(t.id) || 0,
            },
          }
        }),
      })
    }

    // ============================================================
    // v4.7: ADMIN-MODIFY — Super Admin modifies any tenant's subscription (Rule 1.4)
    // Allows: maxUsersAllowed, customPlanType, endDate, remainingSeconds, planHours, planName
    // ============================================================
    if (action === 'admin-modify') {
      // Platform-wide administration is identity-authorized, not tied to the
      // current workspace's tenant membership or MAIN_ADMIN role.
      const access = await requireAuth(req)
      if (access instanceof NextResponse) return access

      if (!isSystemAdminEmail(access.email)) {
        return NextResponse.json({ error: 'FORBIDDEN — Super Admin only' }, { status: 403 })
      }

      const { targetTenantId, modifications } = body
      if (!targetTenantId) {
        return NextResponse.json({ error: 'targetTenantId required' }, { status: 400 })
      }

      // Find the target tenant's subscription
      const targetSub = await db.subscription.findUnique({
        where: { tenantId: targetTenantId },
      })
      if (!targetSub) {
        return NextResponse.json({ error: 'Subscription not found for target tenant' }, { status: 404 })
      }

      // Build update payload from allowed modifications (Rule 1.4)
      const updateData: any = {}
      const allowedFields = [
        'remainingSeconds',
        'planHours',
        'planName',
        'status',
        'isFreeTier',
        'freeTierHours',
        'maxUsersAllowed',
        'customPlanType',
        'endDate',
        'totalSeconds',
      ]

      for (const field of allowedFields) {
        if (field in (modifications || {})) {
          if (field === 'endDate' && modifications[field]) {
            updateData[field] = new Date(modifications[field])
          } else {
            updateData[field] = modifications[field]
          }
        }
      }

      if (Object.keys(updateData).length === 0) {
        return NextResponse.json({ error: 'No valid modifications provided' }, { status: 400 })
      }

      const updated = await db.subscription.update({
        where: { id: targetSub.id },
        data: updateData,
      })

      // Audit log (use existing writeAuditLog signature)
      await writeAuditLog({
        tenantId: targetTenantId,
        userId: access.userId,
        action: 'UPDATE',
        entityType: 'Subscription',
        entityId: targetSub.id,
        entityName: targetSub.planName,
        changes: {
          adminEmail: access.user.email,
          action: 'SUBSCRIPTION_ADMIN_MODIFY',
          modifications: updateData,
          timestamp: new Date().toISOString(),
        } as any,
      })

      console.log(`[SUBSCRIPTION][ADMIN-MODIFY] ${access.user.email} modified tenant ${targetTenantId}:`, updateData)

      return NextResponse.json({
        success: true,
        subscription: {
          id: updated.id,
          tenantId: updated.tenantId,
          planName: updated.planName,
          planHours: updated.planHours,
          remainingSeconds: updated.remainingSeconds,
          status: updated.status,
          endDate: updated.endDate?.toISOString() || null,
          maxUsersAllowed: (updated as any).maxUsersAllowed || null,
          customPlanType: (updated as any).customPlanType || null,
        },
        message: 'Subscription modified by Super Admin (Rule 1.4)',
      })
    }

    // ============================================================
    // LEGACY ADD-EXTRA-ID — retired manual UTR/screenshot purchase path.
    // All paid Extra-ID entitlements must be verified and credited through Razorpay.
    // ============================================================
    if (action === 'add-extra-id') {
      return NextResponse.json(
        { error: 'Manual Extra-ID payments are disabled. Purchase an Extra ID through Razorpay checkout.' },
        { status: 410 }
      )
    }

    // ============================================================
    // v4.96: GET-EXTRA-ID-INFO — Get pricing info for extra IDs
    // ============================================================
    if (action === 'get-extra-id-info') {
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const subscription = await db.subscription.findUnique({ where: { tenantId: access.tenantId } })
      if (!subscription) {
        return NextResponse.json({ error: 'No subscription found' }, { status: 404 })
      }

      const costPerId = 149
      const rechargeIncrease = Math.round(subscription.mrp * 0.15)

      return NextResponse.json({
        costPerId,
        rechargeIncrease,
        currentPlanMRP: subscription.mrp,
        extraJuniorAdminSlots: (subscription as any).extraJuniorAdminSlots || 0,
        extraDataEntrySlots: (subscription as any).extraDataEntrySlots || 0,
        includedSlots: {
          mainAdmin: 1,
          juniorAdmin: 1,
          dataEntry: 1,
          viewOnly: 'Unlimited',
        },
        pricingNote: `Each extra Junior Admin or Data Entry ID costs ₹${costPerId}. Recharge amount increases by 15% of MRP (₹${rechargeIncrease}) for each extra ID.`,
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Subscription error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
