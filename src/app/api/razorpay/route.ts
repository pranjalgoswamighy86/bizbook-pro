import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndRole } from '@/lib/api-helpers'
import crypto from 'crypto'
import Razorpay from 'razorpay'
import {
  SUBSCRIPTION_PLANS_BY_HOURS as PLANS,
  calculateSubscriptionSurcharge,
} from '@/lib/subscription-plans'

// ============================================================
// Razorpay Integration
// ============================================================
// To enable live payments, set these in .env:
//   RAZORPAY_KEY_ID="rzp_live_xxxxx"
//   RAZORPAY_KEY_SECRET="xxxxx"
//
// For testing, use test keys from https://dashboard.razorpay.com/app/keys
//   RAZORPAY_KEY_ID="rzp_test_xxxxx"
//   RAZORPAY_KEY_SECRET="xxxxx"
//
// Paid entitlements are unavailable unless Razorpay is configured.
// ============================================================

function getRazorpayInstance(): Razorpay | null {
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET
  if (!keyId || !keySecret) return null
  return new Razorpay({ key_id: keyId, key_secret: keySecret })
}

const SUBSCRIPTION_PRICING_VERSION = '2026-12-discount-reduction-20'
const LEGACY_PLAN_BASE_PRICES: Record<number, number> = {
  50: 150,
  100: 217,
  200: 285,
  500: 493,
  1000: 562,
}
const LEGACY_PLAN_DISCOUNT_PERCENT: Record<number, number> = {
  50: 80,
  100: 85,
  200: 90,
  500: 93,
  1000: 96,
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // ============================================================
    // CREATE-ORDER — create a Razorpay order for a recharge plan
    // ============================================================
    if (action === 'create-order') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { planHours, purpose } = body

      // ============================================================
      // v4.147: Unified pricing — 2% Razorpay fee + 18% GST on the fee
      // (matches what the frontend dialog shows the user)
      // ============================================================
      const RZP_FEE_RATE = 0.02
      const RZP_GST_ON_FEE_RATE = 0.18
      function applyRzpFees(subtotal: number) {
        const fee = Math.round(subtotal * RZP_FEE_RATE * 100) / 100
        const gst = Math.round(fee * RZP_GST_ON_FEE_RATE * 100) / 100
        const total = Math.round((subtotal + fee + gst) * 100) / 100
        return { fee, gst, total }
      }

      // ============================================================
      // EXTRA-ID purchase (one-time ₹149, no surcharge, no plan hours)
      // ============================================================
      if (purpose === 'extra-id') {
        const EXTRA_ID_COST = 149
        const { fee, gst, total } = applyRzpFees(EXTRA_ID_COST)
        const amountInPaise = Math.round(total * 100)

        const rzp = getRazorpayInstance()
        if (!rzp) {
          return NextResponse.json({ error: 'Razorpay is not configured. Contact support.' }, { status: 500 })
        }

        const order = await rzp.orders.create({
          amount: amountInPaise,
          currency: 'INR',
          receipt: `bizbook_extra_${tenantId.slice(-8)}_${Date.now()}`,
          notes: {
            tenantId,
            purpose: 'extra-id',
            userEmail: access.email,
            basePrice: String(EXTRA_ID_COST),
            rzpFee: String(fee),
            rzpGst: String(gst),
            userName: access.user.name,
          },
        })

        return NextResponse.json({
          mode: 'RAZORPAY',
          orderId: order.id,
          amount: order.amount,
          currency: order.currency,
          keyId: process.env.RAZORPAY_KEY_ID,
          purpose: 'extra-id',
          basePrice: EXTRA_ID_COST,
          rzpFee: fee,
          rzpGst: gst,
          finalPrice: total,
          prefill: { name: access.user.name, email: access.email },
        })
      }

      // ============================================================
      // Default: RECHARGE plan purchase
      // ============================================================
      const plan = PLANS[planHours]
      if (!plan) {
        return NextResponse.json({ error: 'Invalid plan' }, { status: 400 })
      }

      // finalPrice is the discounted plan price before any applicable surcharge or gateway fee.
      const basePrice = plan.finalPrice

      // v4.138: Add 15% surcharge if tenant has extra non-view-only users
      const { rawDb } = await import('@/lib/db-soft-delete')
      // Match the subscription page's shared-wallet calculation across every
      // owner company, and include purchased user slots as well as active users.
      const ownerUserTenants = await rawDb.userTenant.findMany({
        where: { userId: access.userId, role: 'MAIN_ADMIN', isOwner: true },
        select: { tenantId: true },
      })
      const ownerTenantIds = ownerUserTenants.map(row => row.tenantId)
      const walletTenantIds = ownerTenantIds.length > 0 ? ownerTenantIds : [access.tenantId]
      const [nonViewOnlyUsers, walletSubscriptions] = await Promise.all([
        rawDb.userTenant.findMany({
          where: { tenantId: { in: walletTenantIds }, role: { notIn: ['VIEW_ONLY'] } },
          select: { userId: true },
          distinct: ['userId'],
        }),
        rawDb.subscription.findMany({
          where: { tenantId: { in: walletTenantIds } },
          select: { maxUsersAllowed: true },
        }),
      ])
      const actualNonViewOnlyCount = nonViewOnlyUsers.length
      const reservedSlotsCount = walletSubscriptions.reduce((sum, row) => sum + (row.maxUsersAllowed || 0), 0)
      const effectiveNonViewOnlyCount = Math.max(actualNonViewOnlyCount, reservedSlotsCount)
      const hasExtraUsers = effectiveNonViewOnlyCount > 3
      const surchargeAmount = calculateSubscriptionSurcharge(basePrice, hasExtraUsers)

      // v4.147: Replace flat ₹30 fee with 2% + 18% GST (matches frontend)
      const subtotal = basePrice + surchargeAmount
      const { fee: rzpFee, gst: rzpGst, total: finalPrice } = applyRzpFees(subtotal)
      const amountInPaise = Math.round(finalPrice * 100)

      const rzp = getRazorpayInstance()

      // Paid plans must fail closed when Razorpay is unavailable. Never grant
      // paid entitlements through a manual or offline fallback.
      if (!rzp) {
        return NextResponse.json(
          { error: 'Online payments are temporarily unavailable. Please try again later.' },
          { status: 503 }
        )
      }

      // Create a Razorpay order
      const order = await rzp.orders.create({
        amount: amountInPaise,
        currency: 'INR',
        receipt: `bizbook_${tenantId.slice(-8)}_${planHours}h_${Date.now()}`,
        notes: {
          tenantId,
          purpose: 'subscription',
          planHours: String(planHours),
          planName: plan.name,
          pricingVersion: SUBSCRIPTION_PRICING_VERSION,
          discountPercent: String(plan.discountPercent),
          userEmail: access.email,
          basePrice: String(basePrice),
          surcharge: String(surchargeAmount),
          rzpFee: String(rzpFee),
          rzpGst: String(rzpGst),
          userName: access.user.name,
        },
      })

      return NextResponse.json({
        mode: 'RAZORPAY',
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: process.env.RAZORPAY_KEY_ID,
        plan: {
          name: plan.name,
          hours: planHours,
          mrp: plan.mrp,
          discountPercent: plan.discountPercent,
          discountAmount: plan.finalPrice,
          finalPrice,
        },
        prefill: {
          name: access.user.name,
          email: access.email,
        },
      })
    }

    // ============================================================
    // VERIFY-PAYMENT — verify Razorpay signature and activate plan
    // ============================================================
    if (action === 'verify-payment' || action === 'recover-payment') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      let { razorpayOrderId, razorpayPaymentId, razorpaySignature } = body
      const keySecret = process.env.RAZORPAY_KEY_SECRET
      const keyId = process.env.RAZORPAY_KEY_ID
      if (!keySecret || !keyId) {
        return NextResponse.json({ error: 'Razorpay not configured' }, { status: 503 })
      }

      // Recovery accepts only the Razorpay Payment ID. The server resolves its
      // order from Razorpay itself; client-supplied order/plan/tenant metadata
      // is never used to decide which entitlement to grant.
      if (action === 'recover-payment') {
        if (typeof razorpayPaymentId !== 'string' || !razorpayPaymentId.startsWith('pay_')) {
          return NextResponse.json({ error: 'Enter a valid Razorpay Payment ID / transaction reference.' }, { status: 400 })
        }
        const paymentLookup = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
          headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64') },
          cache: 'no-store',
        })
        if (!paymentLookup.ok) {
          return NextResponse.json({ error: 'Razorpay could not find this payment reference. No entitlement was credited.' }, { status: 404 })
        }
        const paymentRecord = await paymentLookup.json()
        if (paymentRecord.id !== razorpayPaymentId || paymentRecord.status !== 'captured' || !paymentRecord.order_id) {
          return NextResponse.json({ error: 'This payment is not captured successfully. No entitlement was credited.' }, { status: 409 })
        }
        razorpayOrderId = paymentRecord.order_id
        razorpaySignature = crypto.createHmac('sha256', keySecret)
          .update(`${razorpayOrderId}|${razorpayPaymentId}`)
          .digest('hex')
      }

      if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
        return NextResponse.json({ error: 'Missing payment details' }, { status: 400 })
      }

      // Verify the signature (same for checkout and server-resolved recovery)

      const expectedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest('hex')

      const expectedBuffer = Buffer.from(expectedSignature, 'hex')
      const suppliedBuffer = Buffer.from(String(razorpaySignature), 'hex')
      if (
        expectedBuffer.length !== suppliedBuffer.length ||
        !crypto.timingSafeEqual(expectedBuffer, suppliedBuffer)
      ) {
        return NextResponse.json({ error: 'Invalid payment signature. Payment verification failed.' }, { status: 400 })
      }

      // Database-enforced idempotency ledger. Unlike a read-before-write check,
      // unique paymentId/orderId constraints serialize concurrent verification
      // attempts across requests, workers, and tenants.
      const existingReceipt = await db.razorpayPaymentReceipt.findFirst({
        where: { OR: [{ paymentId: razorpayPaymentId }, { orderId: razorpayOrderId }] },
      })
      if (existingReceipt) {
        if (existingReceipt.tenantId !== tenantId) {
          return NextResponse.json({ error: 'This payment reference belongs to a different account.' }, { status: 403 })
        }
        if (existingReceipt.paymentId !== razorpayPaymentId || existingReceipt.orderId !== razorpayOrderId) {
          return NextResponse.json({ error: 'This Razorpay order or payment is already linked to a different transaction.' }, { status: 409 })
        }
        const sub = await db.subscription.findUnique({ where: { id: existingReceipt.subscriptionId } })
        return NextResponse.json({
          success: true,
          message: 'Payment already processed (idempotent).',
          idempotent: true,
          subscription: sub ? {
            planHours: sub.planHours,
            planName: sub.planName,
            remainingHours: Math.floor(sub.remainingSeconds / 3600),
            status: sub.status,
            maxUsersAllowed: sub.maxUsersAllowed,
          } : null,
        })
      }

      // Compatibility check for Razorpay payments credited before the receipt
      // ledger was introduced. New credits always create the unique receipt.
      const existingRecharge = await db.recharge.findFirst({
        where: { paymentRef: razorpayPaymentId },
        select: { id: true, planHours: true, planName: true, subscriptionId: true, subscription: { select: { tenantId: true } } },
      })
      if (existingRecharge) {
        if (existingRecharge.subscription.tenantId !== tenantId) {
          return NextResponse.json({ error: 'This payment reference belongs to a different account.' }, { status: 403 })
        }
        const sub = await db.subscription.findUnique({ where: { id: existingRecharge.subscriptionId } })
        return NextResponse.json({
          success: true,
          message: `Payment already processed (legacy idempotent record). Plan: ${existingRecharge.planName}.`,
          idempotent: true,
          subscription: sub ? {
            planHours: sub.planHours,
            planName: sub.planName,
            remainingHours: Math.floor(sub.remainingSeconds / 3600),
            status: sub.status,
            maxUsersAllowed: sub.maxUsersAllowed,
          } : null,
        })
      }

      // The signed callback alone is not enough: fetch the order AND payment
      // from Razorpay, then validate ownership, capture state, amount and currency.
      // Any network/API failure is fail-closed; no client-supplied plan is trusted.
      const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64')
      const [orderRes, paymentRes] = await Promise.all([
        fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`, {
          headers: { Authorization: authHeader },
          cache: 'no-store',
        }),
        fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
          headers: { Authorization: authHeader },
          cache: 'no-store',
        }),
      ])
      if (!orderRes.ok || !paymentRes.ok) {
        return NextResponse.json({ error: 'Unable to verify payment with Razorpay. No entitlement was credited.' }, { status: 502 })
      }
      const order = await orderRes.json()
      const payment = await paymentRes.json()
      if (
        order.id !== razorpayOrderId ||
        order.notes?.tenantId !== tenantId ||
        order.currency !== 'INR' ||
        order.status !== 'paid' ||
        Number(order.amount_paid) < Number(order.amount) ||
        payment.id !== razorpayPaymentId ||
        payment.order_id !== razorpayOrderId ||
        payment.status !== 'captured' ||
        payment.currency !== order.currency ||
        Number(payment.amount) !== Number(order.amount)
      ) {
        return NextResponse.json({ error: 'Payment is not captured or does not match this account, order, amount, or currency. No entitlement was credited.' }, { status: 409 })
      }

      const verifiedPlanHours = order.notes?.planHours ? Number(order.notes.planHours) : null
      // Legacy standard subscription orders created before the purpose note was added
      // contain both planHours and planName. Treat those as subscriptions, then
      // enforce the same server-side plan, price, fee, tenant, and capture checks below.
      const verifiedPurpose = order.notes?.purpose ?? (order.notes?.planHours && order.notes?.planName ? 'subscription' : undefined)
      const basePrice = Number(order.notes?.basePrice)
      const surcharge = Number(order.notes?.surcharge || 0)
      const gatewayFee = Number(order.notes?.rzpFee)
      const gatewayFeeTax = Number(order.notes?.rzpGst)

      // Fail closed for missing or unknown purchase types. Do not silently
      // reinterpret legacy/modified order notes as a subscription purchase.
      if (verifiedPurpose !== 'subscription' && verifiedPurpose !== 'extra-id') {
        return NextResponse.json({ error: 'Razorpay order has an unknown purchase type. No entitlement was credited.' }, { status: 409 })
      }

      let verifiedPlanBasePrice: number | null = null
      let verifiedPlanDiscountPercent: number | null = null
      if (verifiedPurpose === 'subscription') {
        const planHours = verifiedPlanHours
        const plan = planHours !== null ? PLANS[planHours] : null
        const pricingVersion = order.notes?.pricingVersion
        if (planHours === null || !plan || (pricingVersion && pricingVersion !== SUBSCRIPTION_PRICING_VERSION)) {
          return NextResponse.json({ error: 'Razorpay order uses an unknown subscription pricing version.' }, { status: 409 })
        }

        // Preserve already-created checkout orders from before the price change.
        // New orders must carry the current pricing version and exact new amount.
        const isLegacyOrder = !pricingVersion
        const expectedBasePrice = isLegacyOrder
          ? LEGACY_PLAN_BASE_PRICES[planHours]
          : plan.finalPrice
        const expectedSurcharge = isLegacyOrder
          ? Math.round(expectedBasePrice * 0.15)
          : calculateSubscriptionSurcharge(expectedBasePrice, true)
        const expectedDiscountPercent = isLegacyOrder
          ? LEGACY_PLAN_DISCOUNT_PERCENT[planHours]
          : plan.discountPercent
        if (
          !Number.isFinite(expectedBasePrice) ||
          !Number.isFinite(expectedDiscountPercent) ||
          basePrice !== expectedBasePrice ||
          ![0, expectedSurcharge].includes(surcharge)
        ) {
          return NextResponse.json({ error: 'Razorpay order does not match an approved server-priced subscription plan.' }, { status: 409 })
        }
        verifiedPlanBasePrice = expectedBasePrice
        verifiedPlanDiscountPercent = expectedDiscountPercent
      } else if (basePrice !== 149 || surcharge !== 0) {
        return NextResponse.json({ error: 'Extra-ID orders must use the fixed ₹149 price with no plan surcharge.' }, { status: 409 })
      }

      // Recalculate the 2% gateway fee and 18% GST on that fee from the
      // validated server price. Order notes are checked, never trusted alone.
      const expectedGatewayFee = Math.round((basePrice + surcharge) * 0.02 * 100) / 100
      const expectedGatewayFeeTax = Math.round(expectedGatewayFee * 0.18 * 100) / 100
      const expectedAmount = Math.round((basePrice + surcharge + expectedGatewayFee + expectedGatewayFeeTax) * 100)
      if (
        !Number.isFinite(expectedAmount) ||
        expectedAmount <= 0 ||
        expectedAmount !== Number(order.amount) ||
        !Number.isFinite(gatewayFee) ||
        !Number.isFinite(gatewayFeeTax) ||
        gatewayFee !== expectedGatewayFee ||
        gatewayFeeTax !== expectedGatewayFeeTax
      ) {
        return NextResponse.json({ error: 'Razorpay order amount or gateway fees do not match the approved server pricing. No entitlement was credited.' }, { status: 409 })
      }

      // Resolve the same canonical subscription row used by the shared wallet
      // shown by /api/subscription. A user may purchase from any owned company,
      // while the wallet subscription can be stored against another owner company.
      const selectedTenantOwner = await db.userTenant.findFirst({
        where: { tenantId: access.tenantId, role: 'MAIN_ADMIN', isOwner: true, tenant: { isDeleted: false } },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        select: { userId: true },
      })
      const ownerWalletMemberships = selectedTenantOwner
        ? await db.userTenant.findMany({
            where: { userId: selectedTenantOwner.userId, role: 'MAIN_ADMIN', isOwner: true, tenant: { isDeleted: false } },
            orderBy: [{ createdAt: 'asc' }, { tenantId: 'asc' }],
            select: { tenantId: true },
          })
        : []
      const walletTenantIds = [...new Set(ownerWalletMemberships.map(row => row.tenantId))]
      const subscription = await db.subscription.findFirst({
        where: { tenantId: { in: walletTenantIds.length > 0 ? walletTenantIds : [access.tenantId] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      if (!subscription) {
        return NextResponse.json({ error: 'No subscription found for this shared wallet' }, { status: 404 })
      }

      // The receipt tenant remains the company that initiated checkout; the
      // subscriptionId points to the canonical shared-wallet subscription.

      let applied: { subscription: typeof subscription; newMaxUsers?: number }
      try {
        applied = await db.$transaction(async (tx) => {
          // Reserve both globally unique Razorpay identifiers first. If any
          // later write fails, this receipt reservation rolls back with it.
          await tx.razorpayPaymentReceipt.create({
            data: {
              paymentId: razorpayPaymentId,
              orderId: razorpayOrderId,
              tenantId,
              subscriptionId: subscription.id,
              purpose: verifiedPurpose,
              amountPaise: Number(order.amount),
              planHours: verifiedPurpose === 'subscription' ? verifiedPlanHours : null,
            },
          })

          if (verifiedPurpose === 'extra-id') {
            // maxUsersAllowed is nullable for legacy subscriptions. Initialize
            // NULL to the existing default (3) atomically; otherwise increment
            // in SQL so simultaneous purchases cannot overwrite one another.
            const initialized = await tx.subscription.updateMany({
              where: { id: subscription.id, maxUsersAllowed: null },
              data: { maxUsersAllowed: 4 },
            })
            const updatedSubscription = initialized.count === 1
              ? await tx.subscription.findUniqueOrThrow({ where: { id: subscription.id } })
              : await tx.subscription.update({
                  where: { id: subscription.id },
                  data: { maxUsersAllowed: { increment: 1 } },
                })

            await tx.recharge.create({
              data: {
                subscriptionId: updatedSubscription.id,
                planHours: 0,
                planName: 'Extra ID (One-time)',
                mrp: 149,
                discountPercent: 0,
                discountAmount: 149,
                totalSeconds: 0,
                paymentMode: 'RAZORPAY',
                paymentRef: razorpayPaymentId,
                status: 'COMPLETED',
              },
            })
            await tx.auditLog.create({
              data: {
                tenantId,
                userId: access.userId,
                userName: access.user.name,
                action: 'CREATE',
                entityType: 'ExtraId',
                entityName: `Extra ID added (Razorpay: ${razorpayPaymentId})`,
                changes: JSON.stringify({
                  newMaxUsers: updatedSubscription.maxUsersAllowed,
                  paymentId: razorpayPaymentId,
                  orderId: razorpayOrderId,
                }),
              },
            })
            return {
              subscription: updatedSubscription,
              newMaxUsers: updatedSubscription.maxUsersAllowed ?? 4,
            }
          }

          if (!verifiedPlanHours) {
            throw new Error('Missing verified plan hours')
          }
          const plan = PLANS[verifiedPlanHours]
          if (!plan) {
            throw new Error('Invalid verified subscription plan')
          }

          const updatedSubscription = await tx.subscription.update({
            where: { id: subscription.id },
            data: {
              planHours: verifiedPlanHours,
              planName: plan.name,
              mrp: plan.mrp,
              discountPercent: verifiedPlanDiscountPercent ?? plan.discountPercent,
              discountAmount: verifiedPlanBasePrice ?? plan.finalPrice,
              totalSeconds: { increment: plan.totalSeconds },
              remainingSeconds: { increment: plan.totalSeconds },
              status: 'ACTIVE',
              isFreeTier: false,
              mainAdminHours: { increment: plan.roleAllocation.MAIN_ADMIN },
              juniorAdminHours: { increment: plan.roleAllocation.JUNIOR_ADMIN },
              dataEntryHours: { increment: plan.roleAllocation.DATA_ENTRY },
            },
          })

          await tx.recharge.create({
            data: {
              subscriptionId: updatedSubscription.id,
              planHours: verifiedPlanHours,
              planName: plan.name,
              mrp: plan.mrp,
              discountPercent: verifiedPlanDiscountPercent ?? plan.discountPercent,
              discountAmount: verifiedPlanBasePrice ?? plan.finalPrice,
              totalSeconds: plan.totalSeconds,
              paymentMode: 'RAZORPAY',
              paymentRef: razorpayPaymentId,
              status: 'COMPLETED',
            },
          })
          await tx.auditLog.create({
            data: {
              tenantId,
              userId: access.userId,
              userName: access.user.name,
              action: 'CREATE',
              entityType: 'Recharge',
              entityName: `${plan.name} (Razorpay: ${razorpayPaymentId})`,
              changes: JSON.stringify({
                planHours: verifiedPlanHours,
                mrp: plan.mrp,
                paymentId: razorpayPaymentId,
                orderId: razorpayOrderId,
              }),
            },
          })
          return { subscription: updatedSubscription }
        })
      } catch (error: any) {
        // A concurrent request may win the unique receipt insert while this
        // transaction waits. Its failed transaction rolls back all credits.
        if (error?.code === 'P2002') {
          const winningReceipt = await db.razorpayPaymentReceipt.findFirst({
            where: { OR: [{ paymentId: razorpayPaymentId }, { orderId: razorpayOrderId }] },
          })
          if (winningReceipt) {
            if (winningReceipt.tenantId !== tenantId) {
              return NextResponse.json({ error: 'This payment reference belongs to a different account.' }, { status: 403 })
            }
            if (
              winningReceipt.paymentId !== razorpayPaymentId ||
              winningReceipt.orderId !== razorpayOrderId ||
              winningReceipt.purpose !== verifiedPurpose ||
              winningReceipt.amountPaise !== Number(order.amount)
            ) {
              return NextResponse.json({ error: 'This Razorpay order or payment is already linked to a different transaction.' }, { status: 409 })
            }
            const current = await db.subscription.findUnique({ where: { id: winningReceipt.subscriptionId } })
            return NextResponse.json({
              success: true,
              message: 'Payment already processed (idempotent).',
              idempotent: true,
              subscription: current ? {
                planHours: current.planHours,
                planName: current.planName,
                remainingHours: Math.floor(current.remainingSeconds / 3600),
                status: current.status,
                maxUsersAllowed: current.maxUsersAllowed,
              } : null,
            })
          }
        }
        throw error
      }

      return NextResponse.json({
        success: true,
        message: verifiedPurpose === 'extra-id'
          ? `Extra ID activated! Max users now: ${applied.newMaxUsers}.`
          : `${applied.subscription.planName} activated successfully! Payment ID: ${razorpayPaymentId}`,
        subscription: {
          planHours: applied.subscription.planHours,
          planName: applied.subscription.planName,
          remainingHours: Math.floor(applied.subscription.remainingSeconds / 3600),
          status: applied.subscription.status,
          maxUsersAllowed: applied.subscription.maxUsersAllowed,
        },
      })
    }

    // ============================================================
    // GET-KEY — return the Razorpay public key for frontend checkout
    // ============================================================
    if (action === 'get-key') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const keyId = process.env.RAZORPAY_KEY_ID
      if (!keyId) {
        return NextResponse.json({ configured: false, mode: 'MANUAL' })
      }

      return NextResponse.json({
        configured: true,
        mode: 'RAZORPAY',
        keyId,
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('[Razorpay] Error:', error?.message || error)
    console.error('[Razorpay] Stack:', error?.stack?.slice(0, 300))
    // Surface Razorpay's actual error so the frontend can show it
    const rawErr = error?.error?.description || error?.message || 'Internal server error'
    // v4.147: Friendly hint for the most common cause — invalid API keys
    const friendlyHint = /auth|unauthor|401/i.test(rawErr)
      ? ' (Razorpay rejected the API keys — ask admin to verify RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET on Railway)'
      : ''
    return NextResponse.json({
      error: `${rawErr}${friendlyHint}`,
      details: error?.error || undefined,
    }, { status: 500 })
  }
}
