import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'
import crypto from 'crypto'
import Razorpay from 'razorpay'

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

// Plan definitions (must match subscription/route.ts)
const PLANS: Record<number, { name: string; mrp: number; discountAmount: number; totalSeconds: number; roleAllocation: { MAIN_ADMIN: number; JUNIOR_ADMIN: number; DATA_ENTRY: number; VIEW_ONLY: number } }> = {
  50:   { name: '50Hrs Plan',   mrp: 749,   discountAmount: 150, totalSeconds: 180000,  roleAllocation: { MAIN_ADMIN: 10, JUNIOR_ADMIN: 15,  DATA_ENTRY: 25,  VIEW_ONLY: 0 } },
  100:  { name: '100Hrs Plan',  mrp: 1449,  discountAmount: 217, totalSeconds: 360000,  roleAllocation: { MAIN_ADMIN: 20, JUNIOR_ADMIN: 30,  DATA_ENTRY: 50,  VIEW_ONLY: 0 } },
  200:  { name: '200Hrs Plan',  mrp: 2849,  discountAmount: 285, totalSeconds: 720000,  roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60,  DATA_ENTRY: 100, VIEW_ONLY: 0 } },
  500:  { name: '500Hrs Plan',  mrp: 7049,  discountAmount: 493, totalSeconds: 1440000, roleAllocation: { MAIN_ADMIN: 80, JUNIOR_ADMIN: 120, DATA_ENTRY: 200, VIEW_ONLY: 0 } },
  1000: { name: '1000Hrs Plan', mrp: 14049, discountAmount: 562, totalSeconds: 2880000, roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60,  DATA_ENTRY: 100, VIEW_ONLY: 0 } },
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

      // v4.143: `discountAmount` IS the final customer-facing base price (₹150 for 50Hrs).
      // Do NOT compute it as (mrp - discountAmount) — that was the old broken convention.
      const basePrice = plan.discountAmount

      // v4.138: Add 15% surcharge if tenant has extra non-view-only users
      const { rawDb } = await import('@/lib/db-soft-delete')
      const nonViewOnlyCount = await rawDb.userTenant.count({
        where: { tenantId, role: { notIn: ['VIEW_ONLY'] } },
      })
      const hasExtraUsers = nonViewOnlyCount > 3
      const surchargeAmount = hasExtraUsers ? Math.round(basePrice * 0.15) : 0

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
          planHours: String(planHours),
          planName: plan.name,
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
          discountAmount: plan.discountAmount,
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

      // v6.30.3: SECURITY FIX #1 — IDEMPOTENCY (prevents replay/double-credit).
      //
      // PREVIOUS BUG: verify-payment had no dedup on razorpayPaymentId. A
      // double-clicked client, network retry, or replay of the same
      // {razorpayOrderId, razorpayPaymentId, razorpaySignature, planHours}
      // body would credit the wallet AGAIN. The v6.29.7 atomic increment
      // prevents lost-update RACES but does NOT prevent DUPLICATE
      // application of the same payment.
      //
      // FIX: check if this razorpayPaymentId was already credited (stored in
      // Recharge.paymentRef). If yes, return success with the existing
      // subscription state — idempotent. This matches how Razorpay webhooks
      // are meant to be processed (though this app uses client-driven
      // verify-payment, not a webhook).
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
          message: `Payment already processed (idempotent). Plan: ${existingRecharge.planName}.`,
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
      const verifiedPurpose = order.notes?.purpose
      const basePrice = Number(order.notes?.basePrice)
      const surcharge = Number(order.notes?.surcharge || 0)
      const gatewayFee = Number(order.notes?.rzpFee)
      const gatewayFeeTax = Number(order.notes?.rzpGst)

      // Fail closed for missing or unknown purchase types. Do not silently
      // reinterpret legacy/modified order notes as a subscription purchase.
      if (verifiedPurpose !== 'subscription' && verifiedPurpose !== 'extra-id') {
        return NextResponse.json({ error: 'Razorpay order has an unknown purchase type. No entitlement was credited.' }, { status: 409 })
      }

      if (verifiedPurpose === 'subscription') {
        const plan = verifiedPlanHours ? PLANS[verifiedPlanHours] : null
        const allowedSurcharges = plan ? [0, Math.round(plan.discountAmount * 0.15)] : []
        if (!plan || basePrice !== plan.discountAmount || !allowedSurcharges.includes(surcharge)) {
          return NextResponse.json({ error: 'Razorpay order does not match an approved server-priced subscription plan.' }, { status: 409 })
        }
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

      // Payment verified — find subscription
      let subscription = await db.subscription.findUnique({ where: { tenantId } })
      if (!subscription) {
        return NextResponse.json({ error: 'No subscription found' }, { status: 404 })
      }

      // ============================================================
      // EXTRA-ID purchase: increment maxUsersAllowed, no hours added
      // ============================================================
      if (verifiedPurpose === 'extra-id') {
        const currentMax = subscription.maxUsersAllowed ?? 3
        subscription = await db.subscription.update({
          where: { id: subscription.id },
          data: { maxUsersAllowed: currentMax + 1 },
        })

        await db.recharge.create({
          data: {
            subscriptionId: subscription.id,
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

        await writeAuditLog({
          tenantId,
          userId: access.userId,
          userName: access.user.name,
          action: 'CREATE',
          entityType: 'ExtraId',
          entityName: `Extra ID added (Razorpay: ${razorpayPaymentId})`,
          changes: { newMaxUsers: currentMax + 1, paymentId: razorpayPaymentId, orderId: razorpayOrderId },
        })

        return NextResponse.json({
          success: true,
          message: `Extra ID activated! Max users now: ${currentMax + 1}. Payment ID: ${razorpayPaymentId}`,
          subscription: {
            planHours: subscription.planHours,
            planName: subscription.planName,
            remainingHours: Math.floor(subscription.remainingSeconds / 3600),
            status: subscription.status,
            maxUsersAllowed: subscription.maxUsersAllowed,
          },
        })
      }

      // ============================================================
      // Default: RECHARGE plan purchase
      // ============================================================
      // v6.30.3: use verifiedPlanHours (from Razorpay order notes), not the
      // client-supplied planHours, to prevent plan-escalation attacks.
      if (!verifiedPlanHours) {
        return NextResponse.json({ error: 'Missing planHours' }, { status: 400 })
      }
      const plan = PLANS[verifiedPlanHours]
      if (!plan) {
        return NextResponse.json({ error: 'Invalid plan' }, { status: 400 })
      }

      // v6.29.7: CRITICAL FIX — atomic increment (was read-then-write).
      //
      // PREVIOUS BUG: `const newRemaining = subscription.remainingSeconds + plan.totalSeconds`
      // followed by `update({ data: { remainingSeconds: newRemaining } })`.
      // Two concurrent recharges (e.g., double webhook from Razorpay, or a
      // recharge racing with an admin top-up) could both read the same
      // remainingSeconds, both compute the new value, and the second write
      // would overwrite the first → LOST CREDIT (user pays but doesn't get
      // their hours). Same bug class as the v6.29.5 wallet decrement race.
      //
      // FIX: use Prisma atomic { increment: N } operators for every additive
      // field (remainingSeconds, totalSeconds, mainAdminHours, etc.). Postgres
      // executes these as `UPDATE ... SET col = col + N` which is atomic at
      // the row level — concurrent increments serialize correctly and no
      // credit is lost. The plain `planHours`/`planName`/`mrp`/`status`/etc.
      // fields are set values (not additive), so they stay as-is.
      subscription = await db.subscription.update({
        where: { id: subscription.id },
        data: {
          planHours: verifiedPlanHours, // v6.30.3: verified from Razorpay order notes
          planName: plan.name,
          mrp: plan.mrp,
          discountPercent: Math.round((plan.discountAmount / plan.mrp) * 100),
          discountAmount: plan.discountAmount,
          totalSeconds: { increment: plan.totalSeconds },
          remainingSeconds: { increment: plan.totalSeconds },
          status: 'ACTIVE',
          isFreeTier: false,
          mainAdminHours: { increment: plan.roleAllocation.MAIN_ADMIN },
          juniorAdminHours: { increment: plan.roleAllocation.JUNIOR_ADMIN },
          dataEntryHours: { increment: plan.roleAllocation.DATA_ENTRY },
        },
      })

      // Create recharge log with payment details
      await db.recharge.create({
        data: {
          subscriptionId: subscription.id,
          planHours: verifiedPlanHours, // v6.30.3: verified from Razorpay order notes
          planName: plan.name,
          mrp: plan.mrp,
          discountPercent: Math.round((plan.discountAmount / plan.mrp) * 100),
          discountAmount: plan.discountAmount,
          totalSeconds: plan.totalSeconds,
          paymentMode: 'RAZORPAY',
          paymentRef: razorpayPaymentId,
          status: 'COMPLETED',
        },
      })

      await writeAuditLog({
        tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'CREATE',
        entityType: 'Recharge',
        entityName: `${plan.name} (Razorpay: ${razorpayPaymentId})`,
        changes: { planHours: verifiedPlanHours, mrp: plan.mrp, paymentId: razorpayPaymentId, orderId: razorpayOrderId },
      })

      return NextResponse.json({
        success: true,
        message: `${plan.name} activated successfully! Payment ID: ${razorpayPaymentId}`,
        subscription: {
          planHours: subscription.planHours,
          planName: subscription.planName,
          remainingHours: Math.floor(subscription.remainingSeconds / 3600),
          status: subscription.status,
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
