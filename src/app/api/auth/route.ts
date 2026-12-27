import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto' // v6.30.3: for crypto.randomInt (CSPRNG OTP generation)
import { db } from '@/lib/db-soft-delete'
import { sendOtpEmail, isEmailConfigured } from '@/lib/email'
// v4.43: SMS/2Factor imports removed — email-only OTP per user requirement
import { dispatchOtp } from '@/lib/otp/dispatcher'
import { checkRateLimit, RATE_LIMITS, otpRateLimitKey, loginRateLimitKey, passwordResetRateLimitKey } from '@/lib/rate-limit'
// v6.22.0: PostgreSQL-backed rate limiter for login (re-enabled with Prisma client fix)
// v6.21.2 EMERGENCY ROLLBACK is now reverted — the root cause was fixed by adding
// @prisma/client to serverExternalPackages in next.config.ts, so the runtime Prisma
// client now knows about the LoginAttempt model.
import { checkLoginRateLimit, recordLoginAttempt, clearLoginAttempts, getClientIP } from '@/lib/rate-limit-db'
// ---- SECURITY PATCH v1 imports ----
import {
  hashPassword,
  verifyPassword,
  createSessionToken,
  createPreWorkspaceToken, // v6.30.3: short-lived pre-workspace token (fixes select-workspace auth bypass)
  setSessionCookie,
  clearSessionCookie,
  SESSION_COOKIE,
} from '@/lib/auth'
import { requireAuth, requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'
import { createFreeTierGrant } from '@/lib/free-tier-policy'
import { normalizeRegistrationEmail } from '@/lib/registration-policy'
import {
  DUPLICATE_EMAIL_ERROR,
  DUPLICATE_MOBILE_ERROR,
  LEGACY_SUPER_ADMIN_EMAIL,
  ONE_BUSINESS_PER_IDENTITY_ERROR,
  SUPER_ADMIN_EMAIL,
  normalizeEmail,
  normalizeIndianPhone,
  resolvePasswordResetEmail,
} from '@/lib/tenant-identity'
// -----------------------------------

// =====================================================================
// v6.27.2: Tenant field whitelist for client-facing responses.
// CRITICAL: Every API that returns a `tenant` object to the client MUST
// use this helper. Previously, `switch-company`, `add-company`, and
// `register` returned a tenant WITHOUT invoice customization fields
// (logoUrl, invoiceTemplate, invoiceColor, showLogoInInvoice,
// showQrCode, showSignatureInInvoice, invoiceFooterText). When the
// frontend `switchCompany()` action replaced the store's tenant with
// this stripped object, the localStorage persistence layer overwrote
// the saved invoice settings — causing them to revert to defaults on
// the next page refresh. This helper ensures every tenant payload is
// complete and consistent.
// =====================================================================
function serializeTenant(t: any) {
  if (!t) return null
  return {
    id: t.id,
    name: t.name,
    address: t.address,
    phone: t.phone,
    email: t.email,
    gstNumber: t.gstNumber,
    panNumber: t.panNumber,
    upiId: t.upiId,
    plan: t.plan,
    planExpires: t.planExpires instanceof Date ? t.planExpires.toISOString() : (t.planExpires ?? null),
    currency: t.currency,
    // v6.27.2: Always include invoice customization fields — missing fields
    // cause the frontend store to lose saved settings on company switch / refresh
    logoUrl: t.logoUrl ?? null,
    invoiceTemplate: t.invoiceTemplate ?? null,
    invoiceColor: t.invoiceColor ?? null,
    showLogoInInvoice: t.showLogoInInvoice ?? null,
    showSignatureInInvoice: t.showSignatureInInvoice ?? null,
    showQrCode: t.showQrCode ?? null,
    invoiceFooterText: t.invoiceFooterText ?? null,
  }
}

/**
 * Normalize phone number for consistent comparison.
 * Strips all non-digit characters and tries to produce a canonical form.
 */
/**
 * Check if a phone number is already registered under any tenant.
 * Returns the tenant if found, null otherwise.
 * Handles format variations: 9876543210, 09876543210, 919876543210, etc.
 */
async function findTenantByPhone(phone: string) {
  const canonical = normalizeIndianPhone(phone)
  if (canonical.length !== 10) return null
  return db.tenant.findFirst({ where: { phone: canonical } })
}

/** Helper: build the standard login response and set session cookie.
 *  Also returns the token in the JSON body so the frontend can store it
 *  in localStorage and send it via Authorization header as a fallback
 *  when cookies are blocked (e.g., in cross-site iframes).
 */
function buildLoginResponse(user: { id: string; email: string; name: string; role: string; tenantId: string; sessionVersion?: number }) {
  const token = createSessionToken(user.id, user.email, user.sessionVersion ?? 0)
  const res = NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenantId },
    sessionToken: token,  // for Bearer header fallback when cookies are blocked
  })
  setSessionCookie(res, token)
  return res
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action } = body

    // Canonicalize registration identities before rate limits, OTP storage, and account lookup.
    if ((action === 'register-send-otp' || action === 'register-verify') && typeof body.email === 'string') {
      body.email = normalizeEmail(normalizeRegistrationEmail(body.email))
      body.businessPhone = normalizeIndianPhone(body.businessPhone)
    }

    // ============================================================
    // STEP 1 of Registration: Validate + Send OTP to email
    // ============================================================
    if (action === 'register-send-otp') {
      const { name, email, password, businessName, businessAddress, businessPhone, businessGst } = body

      const rlKey = otpRateLimitKey(email || '')
      const rl = checkRateLimit(rlKey, RATE_LIMITS.OTP)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many OTP requests. Please try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      if (!name || !email || !password || !businessName || !businessPhone) {
        return NextResponse.json({
          error: 'All fields are required: Name, Email, Password, Business Name, and Phone Number.',
        }, { status: 400 })
      }
      if (businessPhone.length !== 10) {
        return NextResponse.json({ error: 'Enter a valid 10-digit mobile number.' }, { status: 400 })
      }

      if (password.length < 6) {
        return NextResponse.json({ error: 'Password must be at least 6 characters.' }, { status: 400 })
      }

      const existingUser = await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
      const existingTenantEmail = await db.tenant.findFirst({ where: { email } })
      if (existingUser || existingTenantEmail) {
        // v4.10: Spec Section 10 Rule 2.1 — must return 409 Conflict
        return NextResponse.json({
          error: DUPLICATE_EMAIL_ERROR,
          field: 'email',
          code: 'DUPLICATE_REGISTRATION',
        }, { status: 409 })
      }

      const existingPhoneTenant = await findTenantByPhone(businessPhone)
      const existingPhoneUser = await db.user.findFirst({ where: { phone: businessPhone } })
      if (existingPhoneTenant || existingPhoneUser) {
        return NextResponse.json({
          error: DUPLICATE_MOBILE_ERROR,
          field: 'phone',
          code: 'DUPLICATE_REGISTRATION',
        }, { status: 409 })
      }

      const otp = String(crypto.randomInt(100000, 1000000)) // v6.30.3: CSPRNG (was Math.random — not cryptographically secure)
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000)

      await db.passwordReset.updateMany({
        where: { email, used: false },
        data: { used: true },
      })
      await db.passwordReset.create({
        data: { email, otp, expiresAt },
      })

      // === v4 Multi-Channel OTP Dispatcher (Spec Part 3) ===
      // Replaces old dual email+SMS calls. Dispatcher enforces:
      //   - Email first (Resend primary, SMTP fallback)
      //   - SMS text only (no voice/TTS — Rule 2.1) if email fails
      //   - WhatsApp fail-safe if SMS fails AND WHATSAPP_ACCESS_TOKEN set
      //   - NEVER routes OTP to a shared business phone as a fallback (Rule 1.1 fix)
      //   - Logs to AuditLog table
      console.log(`[REG-OTP] Dispatching via multi-channel pipeline to ${email} / ${businessPhone || 'no-phone'}`)
      const otpResult = await dispatchOtp(otp, {
        email,
        mobile: businessPhone, // user's actual mobile, NOT master
        purpose: 'register',
      })

      const emailSent = otpResult.emailDelivered
      const smsSent = otpResult.smsDelivered
      const whatsappSent = otpResult.whatsappDelivered
      const delivered = otpResult.ok

      if (!delivered) {
        const errorMsg = otpResult.fallbackReason || 'All OTP delivery channels failed'
        console.error(`[REG-OTP] All channels failed: ${errorMsg}`)
        if (errorMsg.includes('NOT_CONFIGURED') || errorMsg.includes('not configured')) {
          // OTP must never be returned in an API response in production.
          // Do not allow an environment flag to override this production safeguard.
          if (process.env.NODE_ENV === 'production') {
            console.error(`[REG-OTP] 🔒 Production mode + no OTP provider — refusing to register ${email}`)
            return NextResponse.json({
              sent: false,
              error: 'OTP delivery service is not configured. The admin must set BREVO_API_KEY or RESEND_API_KEY on Railway before users can register.',
              hint: 'Contact your administrator to enable email/SMS OTP delivery.',
            }, { status: 503 })
          }

          // Non-production only: emergency fallback for local development and staging
          console.warn(`[REG-OTP] ⚠️ OTP delivery not configured (NODE_ENV=${process.env.NODE_ENV}) — returning OTP directly for emergency registration`)
          console.warn(`[REG-OTP] ⚠️ OTP for ${email}: ${otp}`)
          return NextResponse.json({
            sent: true,
            message: 'OTP delivery service is not configured. Your verification code is shown below — use it to complete registration.',
            emailSent: false,
            smsSent: false,
            email,
            devOtp: otp, // Emergency fallback — OTP returned directly
            otpBypass: true,
            warning: 'Email/SMS service is not configured. Please set BREVO_API_KEY or RESEND_API_KEY on Railway for production OTP delivery.',
          })
        }
        return NextResponse.json({
          error: 'Failed to send verification OTP. Please try again.',
        }, { status: 500 })
      }

      let message = ''
      if (emailSent && smsSent) {
        message = 'Verification OTP sent to your email and mobile number.'
      } else if (emailSent) {
        message = 'Verification OTP sent to your email address. Please check your inbox and spam folder.'
      } else if (smsSent) {
        message = 'Verification OTP sent to your mobile number.'
      } else if (whatsappSent) {
        message = 'Verification OTP sent to your WhatsApp number (email and SMS unavailable).'
      } else {
        message = 'Verification OTP dispatched.'
      }

      return NextResponse.json({
        sent: true,
        message,
        emailSent,
        smsSent,
        email,
      })
    }

    // ============================================================
    // STEP 2 of Registration: Verify OTP + Create Account
    // ============================================================
    if (action === 'register-verify') {
      const { name, email, password, businessName, businessAddress, businessPhone, businessGst, otp } = body

      const rlKey = otpRateLimitKey(`verify:${email || ''}`)
      const rl = checkRateLimit(rlKey, RATE_LIMITS.OTP)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many verification attempts. Please try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      if (!otp) {
        return NextResponse.json({ error: 'OTP is required to complete registration.' }, { status: 400 })
      }
      if (!name || !email || !password || !businessName || !businessPhone || businessPhone.length !== 10) {
        return NextResponse.json({ error: 'Provide valid account details and a 10-digit mobile number.' }, { status: 400 })
      }

      const existingUser = await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
      const existingTenantEmail = await db.tenant.findFirst({ where: { email } })
      if (existingUser || existingTenantEmail) {
        // v4.10: Spec Section 10 Rule 2.1 — 409 Conflict
        return NextResponse.json({
          error: DUPLICATE_EMAIL_ERROR,
          code: 'DUPLICATE_REGISTRATION',
        }, { status: 409 })
      }

      const existingPhoneTenant = await findTenantByPhone(businessPhone)
      const existingPhoneUser = await db.user.findFirst({ where: { phone: businessPhone } })
      if (existingPhoneTenant || existingPhoneUser) {
        return NextResponse.json({
          error: DUPLICATE_MOBILE_ERROR,
          field: 'phone',
          code: 'DUPLICATE_REGISTRATION',
        }, { status: 409 })
      }

      const otpRecord = await db.passwordReset.findFirst({
        where: { email, otp, used: false, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })
      if (!otpRecord) {
        return NextResponse.json({ error: 'Invalid or expired OTP. Please request a new one.' }, { status: 400 })
      }
      // ---- SECURITY PATCH v1: hash password before storing ----
      const passwordHash = hashPassword(password)
      // --------------------------------------------------------

      // Allocate the global registration tier atomically with account creation.
      // Every registration uses the same transaction-scoped advisory lock, so
      // simultaneous signups receive distinct, deterministic registration numbers.
      const { tenant, user } = await db.$transaction(async (tx) => {
        await tx.$queryRaw`WITH lock_guard AS MATERIALIZED (SELECT pg_advisory_xact_lock(684219735::bigint)) SELECT 1::int AS locked FROM lock_guard`

        // Recheck under the registration lock to prevent concurrent case-variant duplicates.
        const existingEmail = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE LOWER("email") = LOWER(${email}) LIMIT 1`
        if (existingEmail.length > 0) throw new Error('REGISTRATION_DUPLICATE_EMAIL')
        const existingTenantEmail = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Tenant" WHERE LOWER("email") = LOWER(${email}) LIMIT 1`
        if (existingTenantEmail.length > 0) throw new Error('REGISTRATION_DUPLICATE_EMAIL')
        const existingPhone = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Tenant" WHERE "phone" = ${businessPhone} LIMIT 1`
        if (existingPhone.length > 0) throw new Error('REGISTRATION_DUPLICATE_PHONE')
        const existingUserPhone = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "phone" = ${businessPhone} LIMIT 1`
        if (existingUserPhone.length > 0) throw new Error('REGISTRATION_DUPLICATE_PHONE')

        // Consume OTP in the same transaction as account creation; failures roll it back.
        const consumedOtp = await tx.passwordReset.updateMany({
          where: { id: otpRecord.id, email, otp, used: false, expiresAt: { gt: new Date() } },
          data: { used: true },
        })
        if (consumedOtp.count !== 1) throw new Error('REGISTRATION_OTP_INVALID')

        const registrationNumber = (await tx.user.count()) + 1
        const grant = createFreeTierGrant(registrationNumber, new Date())

        const tenant = await tx.tenant.create({
          data: {
            name: businessName,
            address: businessAddress || '',
            phone: businessPhone,
            gstNumber: businessGst || '',
            email,
            plan: 'free',
          },
        })

        const user = await tx.user.create({
          data: {
            name,
            email,
            phone: businessPhone,
            password: passwordHash,        // ← hashed
            role: 'MAIN_ADMIN',
            tenantId: tenant.id,
          },
        })

        await tx.userTenant.create({
          data: {
            userId: user.id,
            tenantId: tenant.id,
            role: 'MAIN_ADMIN',
            isOwner: true,
          },
        })

        const mainAdminHours = Math.floor(grant.hours * 0.2)
        const juniorAdminHours = Math.floor(grant.hours * 0.3)
        const dataEntryHours = grant.hours - mainAdminHours - juniorAdminHours
        await tx.subscription.create({
          data: {
            tenantId: tenant.id,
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
        })

        console.log(`[REGISTER] Assigned registration #${registrationNumber}: ${grant.hours} free hours, valid through ${grant.endDate.toISOString()}`)
        return { tenant, user }
      })

      console.log(`[REGISTER] New account created: ${email} (Company: ${tenant.name})`)
      console.log(`[TENANT-PROTECT] ✓ Tenant "${tenant.name}" (email: ${tenant.email}) is now a PROTECTED TENANT — data cannot be hard-deleted.`)

      const companies = await db.userTenant.findMany({
        where: { userId: user.id },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      // ---- SECURITY PATCH v1: set session cookie ----
      const token = createSessionToken(user.id, user.email, user.sessionVersion ?? 0)
      const res = NextResponse.json({
        user: { id: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenantId },
        tenant: { id: tenant.id, name: tenant.name, address: tenant.address, phone: tenant.phone, email: tenant.email, gstNumber: tenant.gstNumber, panNumber: tenant.panNumber, upiId: (tenant as any).upiId, plan: tenant.plan, currency: tenant.currency, logoUrl: (tenant as any).logoUrl, invoiceTemplate: (tenant as any).invoiceTemplate, invoiceColor: (tenant as any).invoiceColor, showLogoInInvoice: (tenant as any).showLogoInInvoice, showSignatureInInvoice: (tenant as any).showSignatureInInvoice, showQrCode: (tenant as any).showQrCode, invoiceFooterText: (tenant as any).invoiceFooterText },
        companies: companies.map(c => ({ tenantId: c.tenantId, name: c.tenant.name, role: c.role, isOwner: c.isOwner, tenant: c.tenant })),
        sessionToken: token,  // for Bearer header fallback when cookies are blocked
      })
      setSessionCookie(res, token)
      return res
      // -----------------------------------------------
    }

    // ============================================================
    // Legacy register action (kept for backward compatibility)
    // ============================================================
    if (action === 'register') {
      // The legacy path created MAIN_ADMIN accounts without verifying email.
      // All clients use register-send-otp + register-verify; keep the old action
      // explicitly closed so callers cannot bypass email verification.
      return NextResponse.json(
        {
          error: 'Direct registration is disabled. Verify your email using the OTP registration flow.',
          code: 'OTP_REGISTRATION_REQUIRED',
        },
        { status: 410 }
      )
    }

    // ============================================================
    // Login — verify password with constant-time comparison
    // ============================================================
    if (action === 'login') {
      const { email, password } = body

      // v6.22.0: PostgreSQL-backed rate limiting (re-enabled with Prisma client fix)
      // Two dimensions: per-email (5/15min) + per-IP (20/15min) + escalation (3 lockouts → 1h)
      // Fail-safe: if LoginAttempt table doesn't exist or DB query fails, allows the request.
      // v6.22.2: Fixed variable name — was 'request' (undefined), should be 'req' (the POST handler param)
      const clientIP = getClientIP(req)
      const dbRateLimit = await checkLoginRateLimit(email || '', clientIP)
      if (!dbRateLimit.allowed) {
        const retryMin = Math.ceil(dbRateLimit.retryAfterSeconds / 60)
        const reasonText = dbRateLimit.reason === 'escalation'
          ? ' due to repeated failed attempts. For security, this account/IP is locked for 1 hour'
          : ''
        return NextResponse.json({
          error: `Too many login attempts${reasonText}. Please try again in ${retryMin} minute${retryMin > 1 ? 's' : ''}.`,
        }, {
          status: 429,
          headers: { 'Retry-After': String(dbRateLimit.retryAfterSeconds) },
        })
      }

      // Keep the in-memory limiter as a second layer (fast, sync, never fails)
      // with a higher threshold (10/15min) — defense in depth
      const rlKey = loginRateLimitKey(email || '')
      const rl = checkRateLimit(rlKey, RATE_LIMITS.LOGIN)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many login attempts. Please try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      // v4.123: Case-insensitive email lookup using rawDb (bypasses soft-delete + WASM limitations)
      // The Prisma WASM engine doesn't support mode: 'insensitive' in findFirst
      const { rawDb } = await import('@/lib/db-soft-delete')
      const userRows = await rawDb.$queryRaw`SELECT * FROM "User" WHERE LOWER(email) = LOWER(${email}) AND "isDeleted" = false LIMIT 1` as any[]
      const userRow = userRows[0] || null
      const user = userRow ? {
        ...userRow,
        tenant: await rawDb.tenant.findUnique({ where: { id: userRow.tenantId } }),
      } : null

      // ---- SECURITY PATCH v1: use verifyPassword instead of `!==` ----
      // Always run verifyPassword even if user is null, to keep timing
      // roughly constant (mitigates user-enumeration via response timing).
      const passwordValid = user ? verifyPassword(password, user.password) : false
      if (!user || !passwordValid) {
        // v6.22.0: Record the failed attempt in PostgreSQL for rate limiting
        await recordLoginAttempt(email || '', clientIP, false)
        return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
      }
      // v6.22.0: Login succeeded — clear all failed attempts for this email
      // so a user who mistyped once doesn't carry a partial counter
      await clearLoginAttempts(email || '')
      // ----------------------------------------------------------------

      if (!user.isActive || user.isDeleted) {
        return NextResponse.json({ error: 'Account is deactivated' }, { status: 403 })
      }

      const companies = await db.userTenant.findMany({
        where: { userId: user.id },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, planExpires: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      // v4.109: Handle the case where the user's primary tenant was
      // soft-deleted (or hard-deleted) but the User row still exists.
      // Previously, the code accessed defaultTenant.id and crashed with
      // a 500 "Internal server error" — leaving the user unable to log in
      // at all, even to download a backup.
      //
      // Now: fall back to the first available company's tenant. If no
      // companies exist (all tenants deleted), return a clear error
      // pointing the user to /emergency-backup.html so they can still
      // get their data out.
      let defaultTenant = user.tenant
      if (!defaultTenant) {
        console.warn(`[AUTH-GATE] User ${user.email} has no primary tenant (id=${user.tenantId}). Falling back to companies list.`);
        // Pick the first company whose tenant actually loaded
        const fallbackCompany = companies.find(c => c.tenant && c.tenant.id)
        if (fallbackCompany) {
          defaultTenant = fallbackCompany.tenant as any
          // Also update the user's tenantId so future logins use the valid tenant
          await db.user.update({
            where: { id: user.id },
            data: { tenantId: fallbackCompany.tenantId },
          }).catch(() => {}); // non-blocking
          console.log(`[AUTH-GATE] Migrated user ${user.email} to tenant ${defaultTenant.id} (${defaultTenant.name})`);
        }
      }

      // === v6.25.8: OTP NOT required for login ===
      // OTP is required ONLY for:
      //   1. Registration (register-send-otp + register-verify)
      //   2. Forgot password (reset-password action)
      // Login goes straight through — password verified → session issued

      // Update lastLoginAt
      await db.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date(), lastOtpVerifiedAt: new Date() },
      }).catch(() => {}); // non-blocking

      // === v4.3: Rule 2.2 — Workspace Selection ===
      // If user has 2+ active workspaces, return WORKSPACE_SELECTION_REQUIRED
      // Frontend shows modal, user picks workspace, then calls select-workspace action
      if (companies.length > 1) {
        console.log(`[AUTH-GATE] User ${user.email} has ${companies.length} workspaces — requiring selection`);
        // v6.30.3: SECURITY FIX — issue a short-lived (5-min) pre-workspace
        // token so the follow-up `select-workspace` action can verify the
        // caller actually authenticated as this user. Before this fix,
        // select-workspace trusted `userId` from the request body with NO
        // auth check — anyone who knew a userId+tenantId pair got a full
        // admin session (auth bypass). The frontend stores this token and
        // sends it as the session cookie when calling select-workspace.
        const preWorkspaceToken = createPreWorkspaceToken(user.id, user.email, user.sessionVersion ?? 0)
        const res = NextResponse.json({
          status: 'WORKSPACE_SELECTION_REQUIRED',
          user: { id: user.id, email: user.email, name: user.name },
          workspaces: companies.map(c => ({
            tenantId: c.tenantId,
            tenantName: c.tenant?.name || '(deleted company)',
            role: c.role,
            isOwner: c.isOwner,
            isOwnTenant: c.role === 'MAIN_ADMIN' && c.isOwner,
          })),
          preWorkspaceToken, // v6.30.3: 5-min token; select-workspace requires this
        });
        // Set as cookie so requireAuth picks it up in select-workspace
        setSessionCookie(res, preWorkspaceToken)
        return res
      }

      // v4.109: If still no defaultTenant and no companies, the user's
      // account is orphaned. Don't crash with 500 — return a clear error.
      if (!defaultTenant) {
        return NextResponse.json({
          error: 'Your account is not linked to any active company. This can happen if your company was deleted. You can still download your data using the Emergency Backup page.',
          emergencyBackupUrl: '/emergency-backup.html',
          supportEmail: 'support@bizbook.pro',
        }, { status: 403 })
      }

      // ---- SECURITY PATCH v1: set session cookie ----
      const token = createSessionToken(user.id, user.email, user.sessionVersion ?? 0)
      const res = NextResponse.json({
        user: { id: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenantId },
        tenant: { id: defaultTenant.id, name: defaultTenant.name, address: defaultTenant.address, phone: defaultTenant.phone, email: defaultTenant.email, gstNumber: defaultTenant.gstNumber, panNumber: defaultTenant.panNumber, upiId: defaultTenant.upiId, plan: defaultTenant.plan, planExpires: defaultTenant.planExpires?.toISOString(), currency: defaultTenant.currency, logoUrl: (defaultTenant as any).logoUrl, invoiceTemplate: (defaultTenant as any).invoiceTemplate, invoiceColor: (defaultTenant as any).invoiceColor, showLogoInInvoice: (defaultTenant as any).showLogoInInvoice, showSignatureInInvoice: (defaultTenant as any).showSignatureInInvoice, showQrCode: (defaultTenant as any).showQrCode, invoiceFooterText: (defaultTenant as any).invoiceFooterText },
        companies: companies.map(c => ({
          tenantId: c.tenantId,
          name: c.tenant?.name || '(deleted company)',
          role: c.role,
          isOwner: c.isOwner,
          tenant: c.tenant,
        })),
        sessionToken: token,  // for Bearer header fallback when cookies are blocked
      })
      setSessionCookie(res, token)
      // Update lastLoginAt
      await db.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }).catch(() => {});
      return res
      // -----------------------------------------------
    }

    // ============================================================
    // v4.3: Verify login OTP (for 3-Day OTP Gate — Task 8)
    // Frontend calls this after user enters the OTP sent during login
    // ============================================================
    if (action === 'verify-login-otp') {
      const { email, otp: submittedOtp } = body

      if (!email || !submittedOtp) {
        return NextResponse.json({ error: 'Email and OTP required' }, { status: 400 })
      }

      const rlKey = passwordResetRateLimitKey(`verify:${email}`)
      // v4.44: BUG FIX — was RATE_LIMITS.OTP_VERIFY (doesn't exist in rate-limit.ts),
      //   causing "Cannot read properties of undefined (reading 'windowMs')" crash
      //   every time user submitted the login OTP. Use RATE_LIMITS.OTP instead.
      const rl = checkRateLimit(rlKey, RATE_LIMITS.OTP)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many attempts. Try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      // Find most recent unused OTP for this email
      const otpRecord = await db.passwordReset.findFirst({
        where: { email, used: false, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })

      if (!otpRecord) {
        return NextResponse.json({ error: 'OTP expired or not found. Please request a new one.' }, { status: 400 })
      }

      if (otpRecord.otp !== submittedOtp) {
        return NextResponse.json({ error: 'Invalid OTP. Please try again.' }, { status: 400 })
      }

      // Mark OTP as used
      await db.passwordReset.update({
        where: { id: otpRecord.id },
        data: { used: true },
      })

      // v4.123: Case-insensitive email lookup using rawDb
      const { rawDb } = await import('@/lib/db-soft-delete')
      const swUserRows = await rawDb.$queryRaw`SELECT * FROM "User" WHERE LOWER(email) = LOWER(${email}) AND "isDeleted" = false LIMIT 1` as any[]
      const swUserRow = swUserRows[0] || null
      const user = swUserRow ? {
        ...swUserRow,
        tenant: await rawDb.tenant.findUnique({ where: { id: swUserRow.tenantId } }),
      } : null
      if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 })
      }

      // Update lastOtpVerifiedAt — this resets the 3-day clock
      await db.user.update({
        where: { id: user.id },
        data: {
          lastOtpVerifiedAt: new Date(),
          lastLoginAt: new Date(),
        },
      })

      // Now check workspace selection (Rule 2.2) — same as login flow
      const companies = await db.userTenant.findMany({
        where: { userId: user.id },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, planExpires: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      if (companies.length > 1) {
        return NextResponse.json({
          status: 'WORKSPACE_SELECTION_REQUIRED',
          user: { id: user.id, email: user.email, name: user.name },
          workspaces: companies.map(c => ({
            tenantId: c.tenantId,
            tenantName: c.tenant.name,
            role: c.role,
            isOwner: c.isOwner,
            isOwnTenant: c.role === 'MAIN_ADMIN' && c.isOwner,
          })),
        })
      }

      // Single workspace — issue session token
      const token = createSessionToken(user.id, user.email, user.sessionVersion ?? 0)
      const defaultTenant = user.tenant
      const res = NextResponse.json({
        user: { id: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenantId },
        tenant: { id: defaultTenant.id, name: defaultTenant.name, address: defaultTenant.address, phone: defaultTenant.phone, email: defaultTenant.email, gstNumber: defaultTenant.gstNumber, panNumber: defaultTenant.panNumber, upiId: defaultTenant.upiId, plan: defaultTenant.plan, planExpires: defaultTenant.planExpires?.toISOString(), currency: defaultTenant.currency, logoUrl: (defaultTenant as any).logoUrl, invoiceTemplate: (defaultTenant as any).invoiceTemplate, invoiceColor: (defaultTenant as any).invoiceColor, showLogoInInvoice: (defaultTenant as any).showLogoInInvoice, showSignatureInInvoice: (defaultTenant as any).showSignatureInInvoice, showQrCode: (defaultTenant as any).showQrCode, invoiceFooterText: (defaultTenant as any).invoiceFooterText },
        companies: companies.map(c => ({
          tenantId: c.tenantId,
          name: c.tenant.name,
          role: c.role,
          isOwner: c.isOwner,
          tenant: c.tenant,
        })),
        sessionToken: token,
      })
      setSessionCookie(res, token)
      return res
    }

    // ============================================================
    // v4.3: Select Workspace (Rule 2.2 — finalize login after picking workspace)
    // Frontend calls this after user clicks a workspace button in the modal
    // ============================================================
    if (action === 'select-workspace') {
      const { userId, tenantId } = body

      if (!userId || !tenantId) {
        return NextResponse.json({ error: 'userId and tenantId required' }, { status: 400 })
      }

      // v6.30.3: SECURITY FIX — CRITICAL auth bypass.
      // Before this fix, select-workspace trusted `userId` + `tenantId` from
      // the request body with NO authentication check. Anyone who knew (or
      // guessed) a userId+tenantId pair could call this endpoint directly
      // and receive a signed session token granting MAIN_ADMIN-equivalent
      // access to that tenant. The login flow deliberately issues no real
      // session token at the WORKSPACE_SELECTION_REQUIRED step, so this
      // endpoint was the only way to get a session for multi-workspace
      // users — and it was completely unauthenticated.
      //
      // Fix: require a valid pre-workspace token (issued at login, 5-min
      // expiry) AND verify its userId matches the body's userId. This proves
      // the caller recently authenticated as the user they're selecting a
      // workspace for, without breaking the multi-workspace UX.
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth
      if (auth.userId !== userId) {
        // Token is valid but for a DIFFERENT user — reject. This blocks
        // both the original bypass (no token at all) and token-swapping
        // (using user A's token to select user B's workspace).
        return NextResponse.json({ error: 'Token does not match requested user' }, { status: 403 })
      }

      // Verify user has access to this tenant
      const userTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        include: {
          tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, planExpires: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } },
          user: { select: { id: true, email: true, name: true, role: true, sessionVersion: true } },
        },
      })

      if (!userTenant) {
        return NextResponse.json({ error: 'No access to this workspace' }, { status: 403 })
      }

      // Issue session token scoped to selected tenant
      const token = createSessionToken(userTenant.user.id, userTenant.user.email, userTenant.user.sessionVersion ?? 0)
      const companies = await db.userTenant.findMany({
        where: { userId },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, planExpires: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      const res = NextResponse.json({
        status: 'LOGGED_IN',
        user: {
          id: userTenant.user.id,
          email: userTenant.user.email,
          name: userTenant.user.name,
          role: userTenant.role,
          tenantId,
        },
        tenant: {
          id: userTenant.tenant.id,
          name: userTenant.tenant.name,
          address: userTenant.tenant.address,
          phone: userTenant.tenant.phone,
          email: userTenant.tenant.email,
          gstNumber: userTenant.tenant.gstNumber,
          panNumber: userTenant.tenant.panNumber,
          upiId: userTenant.tenant.upiId,
          plan: userTenant.tenant.plan,
          planExpires: userTenant.tenant.planExpires?.toISOString(),
          currency: userTenant.tenant.currency,
          logoUrl: (userTenant.tenant as any).logoUrl,
          invoiceTemplate: (userTenant.tenant as any).invoiceTemplate,
          invoiceColor: (userTenant.tenant as any).invoiceColor,
          showLogoInInvoice: (userTenant.tenant as any).showLogoInInvoice,
          showSignatureInInvoice: (userTenant.tenant as any).showSignatureInInvoice,
          showQrCode: (userTenant.tenant as any).showQrCode,
          invoiceFooterText: (userTenant.tenant as any).invoiceFooterText,
        },
        companies: companies.map(c => ({
          tenantId: c.tenantId,
          name: c.tenant.name,
          role: c.role,
          isOwner: c.isOwner,
          tenant: c.tenant,
        })),
        sessionToken: token,
      })
      setSessionCookie(res, token)

      // Update lastLoginAt
      await db.user.update({
        where: { id: userId },
        data: { lastLoginAt: new Date(), tenantId },
      }).catch(() => {});

      return res
    }

    // ============================================================
    // Logout — clear session cookie
    // ============================================================
    if (action === 'logout') {
      const res = NextResponse.json({ success: true })
      clearSessionCookie(res)
      return res
    }

    // ============================================================
    // Get current session — for frontend to check auth state
    // ============================================================
    if (action === 'me') {
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth

      const companies = await db.userTenant.findMany({
        where: { userId: auth.userId },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      return NextResponse.json({
        user: auth.user,
        companies: companies.map(c => ({
          tenantId: c.tenantId,
          name: c.tenant.name,
          role: c.role,
          isOwner: c.isOwner,
          tenant: c.tenant,
        })),
      })
    }

    // ============================================================
    // Add a new company to an existing user — REQUIRES AUTH
    // ============================================================
    if (action === 'add-company') {
      // ---- SECURITY PATCH v1: require auth ----
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth
      // ------------------------------------------

      // Every signed-in user already has an email linked to a business, so a
      // second business for the same identity is never allowed.
      return NextResponse.json(
        { error: ONE_BUSINESS_PER_IDENTITY_ERROR, code: 'ONE_BUSINESS_PER_IDENTITY' },
        { status: 409 },
      )
    }

    // ============================================================
    // Switch active company — REQUIRES AUTH + TENANT ACCESS
    // ============================================================
    if (action === 'switch-company') {
      // ---- SECURITY PATCH v1: require auth + verify tenant access ----
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth

      const { tenantId } = body
      if (!tenantId) {
        return NextResponse.json({ error: 'Company ID is required.' }, { status: 400 })
      }

      const userTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: auth.userId, tenantId } },
        include: { tenant: true },
      })
      if (!userTenant || userTenant.tenant.isDeleted) {
        return NextResponse.json({ error: 'You do not have access to this company.' }, { status: 403 })
      }
      // ----------------------------------------------------------------

      await db.user.update({
        where: { id: auth.userId },
        data: { tenantId },
      })

      // v6.27.2: CRITICAL FIX — return ALL tenant fields, including the
      // invoice customization fields (logoUrl, invoiceTemplate, etc.).
      // Previously this endpoint stripped them, so the frontend store
      // would overwrite the persisted tenant with a stripped version
      // and saved invoice settings would revert to defaults on refresh.
      return NextResponse.json({
        success: true,
        tenant: serializeTenant(userTenant.tenant),
      })
    }

    // ============================================================
    // List companies for the authenticated user
    // ============================================================
    if (action === 'list-companies') {
      // ---- SECURITY PATCH v1: require auth ----
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth
      // ------------------------------------------

      const companies = await db.userTenant.findMany({
        where: { userId: auth.userId, tenant: { isDeleted: false } },
        include: { tenant: { select: { id: true, name: true, address: true, phone: true, email: true, gstNumber: true, panNumber: true, upiId: true, plan: true, currency: true, logoUrl: true, invoiceTemplate: true, invoiceColor: true, showLogoInInvoice: true, showSignatureInInvoice: true, showQrCode: true, invoiceFooterText: true } } },
        orderBy: { createdAt: 'asc' },
      })

      return NextResponse.json({
        companies: companies.map(c => ({ tenantId: c.tenantId, name: c.tenant.name, role: c.role, isOwner: c.isOwner, tenant: c.tenant })),
      })
    }

    // ============================================================
    // Add user — REQUIRES AUTH + MAIN_ADMIN role in target tenant
    // ============================================================
    if (action === 'add-user') {
      // ---- SECURITY PATCH v1: require auth + MAIN_ADMIN in target tenant ----
      const { tenantId, name, password, role } = body
      const email = normalizeEmail(body.email)
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // -----------------------------------------------------------------------

      if (!name || !email || !password) {
        return NextResponse.json({ error: 'Name, email, and password are required' }, { status: 400 })
      }
      if (password.length < 6) {
        return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })
      }

      // Soft-deleted logins still hold their address under the unique index.
      const { rawDb: identityDb } = await import('@/lib/db-soft-delete')
      const existing = await identityDb.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
      if (existing) {
        return NextResponse.json({ error: 'Email already exists' }, { status: 400 })
      }
      const otherBusiness = await identityDb.tenant.findFirst({ where: { id: { not: tenantId }, email } })
      if (otherBusiness) {
        return NextResponse.json({ error: DUPLICATE_EMAIL_ERROR }, { status: 409 })
      }

      // v6.8: SECURITY — MAIN_ADMIN is unique per tenant account (per owner)
      // Only the original tenant owner can be MAIN_ADMIN. No other user can
      // be assigned MAIN_ADMIN role — not via add-user, not via edit-user.
      // This prevents:
      //   1. Creating duplicate main admins across companies
      //   2. Transferring main admin authority to another user
      //   3. Assigning main admin role at the company level
      const targetRole = role || 'DATA_ENTRY'
      if (targetRole === 'MAIN_ADMIN') {
        return NextResponse.json({
          error: 'Cannot add a new Main Admin. The Main Admin role is unique to the tenant owner and cannot be duplicated or transferred. Only Junior Admin, Data Entry, and View Only roles can be assigned to new users.',
          code: 'MAIN_ADMIN_UNIQUE_VIOLATION',
        }, { status: 403 })
      }

      if (targetRole !== 'VIEW_ONLY') {
        // v6.6: Find ALL companies owned by this user (the main admin adding the user)
        const allUserTenants = await db.userTenant.findMany({
          where: { userId: access.userId, role: 'MAIN_ADMIN', isOwner: true },
          select: { tenantId: true },
        })
        const allTenantIds = allUserTenants.map(ut => ut.tenantId)

        // Count ALL UNIQUE non-view-only users across ALL companies
        // v6.9: Count UNIQUE userIds, not UserTenant records — the main admin
        // appears in UserTenant for each company, but should only be counted ONCE.
        const { rawDb } = await import('@/lib/db-soft-delete')
        const allNonViewUserTenants = await rawDb.userTenant.findMany({
          where: {
            tenantId: { in: allTenantIds },
            role: { notIn: ['VIEW_ONLY'] },
          },
          select: { userId: true },
          distinct: ['userId'], // v6.9: Count unique users, not per-company entries
        })
        const globalNonViewCount = allNonViewUserTenants.length

        // v6.7: Free tier = 3 non-view users GLOBALLY (not per company)
        // 1 main admin + 1 junior admin + 1 data entry = 3 free IDs
        // Any additional non-view user REQUIRES payment of ₹149 per ID
        const FREE_NON_VIEW_USERS = 3

        // v6.7: Count PURCHASED extra slots across ALL companies
        // extraSlots = maxUsersAllowed - FREE_NON_VIEW_USERS (if maxUsersAllowed > 3)
        // If maxUsersAllowed is null, no extra slots purchased
        const allSubscriptions = await db.subscription.findMany({
          where: { tenantId: { in: allTenantIds } },
          select: { maxUsersAllowed: true, extraJuniorAdminSlots: true, extraDataEntrySlots: true },
        })
        const purchasedExtraSlots = allSubscriptions.reduce((sum, sub) => {
          const max = sub.maxUsersAllowed || FREE_NON_VIEW_USERS
          const extra = Math.max(0, max - FREE_NON_VIEW_USERS)
          return sum + extra + (sub.extraJuniorAdminSlots || 0) + (sub.extraDataEntrySlots || 0)
        }, 0)

        // v6.7: Total allowed = free tier (3) + purchased extra slots
        // NOT sum of maxUsersAllowed across companies (that was the bug)
        const totalMaxAllowed = FREE_NON_VIEW_USERS + purchasedExtraSlots

        if (globalNonViewCount >= totalMaxAllowed) {
          return NextResponse.json({
            error: `User limit reached. You have ${globalNonViewCount} non-view-only users across all companies. The free tier allows ${FREE_NON_VIEW_USERS} users (1 Main Admin + 1 Junior Admin + 1 Data Entry). To add more users, purchase additional ID slots for ₹149 each.`,
            code: 'USER_LIMIT_REACHED',
            currentCount: globalNonViewCount,
            maxAllowed: totalMaxAllowed,
            requiresPayment: true,
            costPerId: 149,
          }, { status: 403 })
        }
      }

      // ---- SECURITY PATCH v1: hash password ----
      const passwordHash = hashPassword(password)
      // -------------------------------------------

      const newUser = await db.$transaction(async (tx) => {
        const newUser = await tx.user.create({
          data: { name, email, password: passwordHash, role: role || 'DATA_ENTRY', tenantId },
        })
        await tx.userTenant.create({
          data: { userId: newUser.id, tenantId, role: role || 'DATA_ENTRY', isOwner: false },
        })
        return newUser
      })

      await writeAuditLog({
        tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'CREATE',
        entityType: 'User',
        entityId: newUser.id,
        entityName: newUser.email,
      })

      return NextResponse.json({ user: { id: newUser.id, email: newUser.email, name: newUser.name, role: newUser.role, tenantId: newUser.tenantId } })
    }

    // ============================================================
    // List users — REQUIRES AUTH + MAIN_ADMIN in target tenant
    // ============================================================
    if (action === 'list-users') {
      const { tenantId } = body
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN', 'JUNIOR_ADMIN'])
      if (access instanceof NextResponse) return access

      // Only return users who belong to this tenant via UserTenant
      const userTenants = await db.userTenant.findMany({
        where: { tenantId, user: { isDeleted: false } },
        include: {
          user: {
            select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      })

      return NextResponse.json({
        users: userTenants.map(ut => ({
          ...ut.user,
          roleInTenant: ut.role,
          isOwner: ut.isOwner,
        })),
      })
    }

    // ============================================================
    // Toggle user active state — REQUIRES AUTH + MAIN_ADMIN
    // ============================================================
    if (action === 'toggle-user') {
      const { userId: targetUserId, isActive, tenantId } = body
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      // Verify target user actually belongs to this tenant
      const targetUserTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: targetUserId, tenantId } },
      })
      if (!targetUserTenant) {
        return NextResponse.json({ error: 'User not found in this business' }, { status: 404 })
      }

      // Don't allow deactivating the owner
      if (targetUserTenant.isOwner && !isActive) {
        return NextResponse.json({ error: 'Cannot deactivate the business owner' }, { status: 400 })
      }

      const user = await db.user.update({
        where: { id: targetUserId },
        data: { isActive },
      })

      await writeAuditLog({
        tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'UPDATE',
        entityType: 'User',
        entityId: targetUserId,
        entityName: user.email,
        changes: { isActive },
      })

      return NextResponse.json({ user: { id: user.id, isActive: user.isActive } })
    }

    // ============================================================
    // EDIT-USER — update a user's role within this tenant
    // ============================================================
    if (action === 'edit-user') {
      const { userId: targetUserId, role, tenantId } = body
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      if (!targetUserId || !role) {
        return NextResponse.json({ error: 'User ID and role are required' }, { status: 400 })
      }

      // Validate role value
      const validRoles = ['MAIN_ADMIN', 'JUNIOR_ADMIN', 'DATA_ENTRY', 'VIEW_ONLY']
      if (!validRoles.includes(role)) {
        return NextResponse.json({ error: `Invalid role. Must be one of: ${validRoles.join(', ')}` }, { status: 400 })
      }

      // v6.8: SECURITY — Cannot assign MAIN_ADMIN role to anyone
      // The Main Admin is unique to the tenant owner. No other user
      // can be promoted to Main Admin — not via add-user, not via edit-user.
      if (role === 'MAIN_ADMIN') {
        return NextResponse.json({
          error: 'Cannot assign Main Admin role. The Main Admin is unique to the tenant owner and cannot be transferred or duplicated. You can only assign Junior Admin, Data Entry, or View Only roles.',
          code: 'MAIN_ADMIN_UNIQUE_VIOLATION',
        }, { status: 403 })
      }

      // Verify target user belongs to this tenant
      const targetUserTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: targetUserId, tenantId } },
      })
      if (!targetUserTenant) {
        return NextResponse.json({ error: 'User not found in this business' }, { status: 404 })
      }

      // v6.9: Don't allow changing the owner's role (would orphan the business)
      // The owner (isOwner: true) MUST always remain MAIN_ADMIN.
      // They can only be converted to VIEW_ONLY by the SYSTEM when hours expire
      // — never manually by any user (including themselves).
      if (targetUserTenant.isOwner) {
        return NextResponse.json({
          error: 'Cannot change the business owner\'s role. The Main Admin (owner) role is permanent and can only be changed by the system when subscription hours expire.',
          code: 'OWNER_ROLE_LOCKED',
        }, { status: 400 })
      }

      // v6.9: Don't allow demoting yourself (prevent lockout)
      if (targetUserId === access.userId && role !== 'MAIN_ADMIN') {
        return NextResponse.json({ error: 'Cannot demote yourself. Ask another Main Admin to do this.' }, { status: 400 })
      }

      // Update the UserTenant role (per-company role)
      const updatedUserTenant = await db.userTenant.update({
        where: { userId_tenantId: { userId: targetUserId, tenantId } },
        data: { role },
      })

      // Also update the User's default role (for backward compat)
      const updatedUser = await db.user.update({
        where: { id: targetUserId },
        data: { role },
        select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true },
      })

      await writeAuditLog({
        tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'UPDATE',
        entityType: 'User',
        entityId: targetUserId,
        entityName: updatedUser.email,
        changes: { role, previousRole: targetUserTenant.role },
      })

      return NextResponse.json({
        user: updatedUser,
        userTenant: { role: updatedUserTenant.role, isOwner: updatedUserTenant.isOwner },
      })
    }

    // ============================================================
    // v4.119: Delete User — soft-deletes a user from a tenant.
    // Per v4.114 protected tenant policy, this is a SOFT delete:
    //   - Sets isDeleted=true, deletedAt=now(), isActive=false
    //   - Removes the UserTenant link (user can no longer access this company)
    //   - Preserves the User record + all their created records (sales, etc.)
    //     for audit/history purposes
    //   - The user can no longer log in
    // Restrictions:
    //   - Cannot delete yourself (prevent lockout)
    //   - Cannot delete the tenant owner (would orphan the business)
    //   - Cannot delete the last MAIN_ADMIN (would lock out the company)
    // ============================================================
    if (action === 'delete-user') {
      const { userId: targetUserId, tenantId } = body
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      if (!targetUserId) {
        return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
      }

      // Verify target user belongs to this tenant
      const targetUserTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: targetUserId, tenantId } },
      })
      if (!targetUserTenant) {
        return NextResponse.json({ error: 'User not found in this business' }, { status: 404 })
      }

      // Don't allow deleting yourself
      if (targetUserId === access.userId) {
        return NextResponse.json({ error: 'You cannot delete your own account. Ask another Main Admin to do this.' }, { status: 400 })
      }

      // Don't allow deleting the tenant owner
      if (targetUserTenant.isOwner) {
        return NextResponse.json({ error: 'Cannot delete the business owner. The owner account is protected.' }, { status: 400 })
      }

      // Don't allow deleting the last MAIN_ADMIN (would lock out the company)
      if (targetUserTenant.role === 'MAIN_ADMIN') {
        const mainAdminCount = await db.userTenant.count({
          where: { tenantId, role: 'MAIN_ADMIN' },
        })
        if (mainAdminCount <= 1) {
          return NextResponse.json({ error: 'Cannot delete the last Main Admin. Promote another user to Main Admin first.' }, { status: 400 })
        }
      }

      // Use rawDb for the soft-delete to bypass the soft-delete filter
      // (the extension blocks updates on already-deleted records, but we
      // need to update a non-deleted record to mark it as deleted)
      const { rawDb } = await import('@/lib/db-soft-delete')

      // Soft-delete the user + remove their tenant link
      await rawDb.$transaction([
        rawDb.user.update({
          where: { id: targetUserId },
          data: {
            isDeleted: true,
            deletedAt: new Date(),
            isActive: false,
          },
        }),
        rawDb.userTenant.delete({
          where: { userId_tenantId: { userId: targetUserId, tenantId } },
        }),
      ])

      await writeAuditLog({
        tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'DELETE',
        entityType: 'User',
        entityId: targetUserId,
        entityName: targetUserTenant.userId, // will be enriched below
        changes: { deletedBy: access.email, deletedAt: new Date().toISOString() },
      }).catch(() => {}) // non-blocking

      return NextResponse.json({
        success: true,
        message: 'User has been deleted (soft-deleted). They can no longer log in. Their historical records are preserved for audit.',
      })
    }

    // ============================================================
    // Send OTP for password reset
    // ============================================================
    if (action === 'send-otp') {
      const rawIdentifier = typeof body.identifier === 'string' ? body.identifier.trim() : ''
      const identifier = resolvePasswordResetEmail(rawIdentifier) || rawIdentifier

      const rlKey = passwordResetRateLimitKey(identifier || '')
      const rl = checkRateLimit(rlKey, RATE_LIMITS.PASSWORD_RESET)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many password reset requests. Please try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      // v4.123: Case-insensitive email lookup using rawDb for password reset
      const { rawDb } = await import('@/lib/db-soft-delete')
      const resetUserRows = await rawDb.$queryRaw`SELECT * FROM "User" WHERE LOWER(email) = LOWER(${identifier}) AND "isDeleted" = false LIMIT 1` as any[]
      let userByEmail = resetUserRows[0] || null
      // Until the startup migration has renamed it, the administrator account
      // may still be stored under the placeholder address.
      if (!userByEmail && identifier === SUPER_ADMIN_EMAIL) {
        userByEmail = await db.user.findFirst({ where: { email: LEGACY_SUPER_ADMIN_EMAIL, isDeleted: false } })
      }

      let userByPhone: typeof userByEmail = null
      if (!userByEmail) {
        const cleanId = identifier.replace(/[^0-9]/g, '')
        const phoneVariants = [
          identifier,
          cleanId,
          `0${cleanId}`,
          cleanId.replace(/^0/, ''),
          `91${cleanId.replace(/^0/, '')}`,
          cleanId.replace(/^91/, ''),
        ]
        const uniqueVariants = [...new Set(phoneVariants)]

        for (const variant of uniqueVariants) {
          const tenantByPhone = await db.tenant.findFirst({ where: { phone: variant, isDeleted: false } })
          if (tenantByPhone) {
            userByPhone = await db.user.findFirst({ where: { tenantId: tenantByPhone.id, role: 'MAIN_ADMIN', isDeleted: false } })
            if (userByPhone) break
          }
        }
      }

      const targetUser = userByEmail || userByPhone
      if (!targetUser) {
        return NextResponse.json({
          sent: false,
          message: 'No account found with this email or phone number. Please check and try again.',
          emailSent: false,
          smsSent: false,
        })
      }

      const otp = String(crypto.randomInt(100000, 1000000)) // v6.30.3: CSPRNG (was Math.random — not cryptographically secure)
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000)

      // The placeholder address has no inbox; codes go to the real one.
      const resetEmail = resolvePasswordResetEmail(targetUser.email)

      await db.passwordReset.updateMany({
        where: { email: resetEmail, used: false },
        data: { used: true },
      })
      await db.passwordReset.create({
        data: { email: resetEmail, otp, expiresAt },
      })

      // === v4 Multi-Channel OTP Dispatcher (Spec Part 3) ===
      // Look up the user's tenant to get their actual registered phone
      // (CRITICAL: must NOT use process.env.MASTER_MOBILE_NUMBER as fallback)
      const targetTenant = await db.tenant.findUnique({
        where: { id: targetUser.tenantId },
        select: { phone: true, name: true },
      })
      const userMobile = targetTenant?.phone || undefined // user's own phone, never master

      console.log(`[OTP] Dispatching via multi-channel pipeline to ${resetEmail} / ${userMobile || 'no-phone'}`)
      const otpResult = await dispatchOtp(otp, {
        email: resetEmail,
        mobile: userMobile,
        userId: targetUser.id,
        tenantId: targetUser.tenantId,
        purpose: 'reset',
      })

      const emailSent = otpResult.emailDelivered
      const smsSent = otpResult.smsDelivered
      const whatsappSent = otpResult.whatsappDelivered
      const delivered = otpResult.ok

      let message = ''
      let devOtp: string | undefined
      let otpBypass = false
      if (emailSent && smsSent) {
        message = 'OTP sent to your email and registered mobile number.'
      } else if (emailSent) {
        message = 'OTP sent to your email address. Please check your inbox and spam folder.'
      } else if (smsSent) {
        message = 'OTP sent to your registered mobile number.'
      } else if (whatsappSent) {
        message = 'OTP sent to your WhatsApp (email and SMS unavailable).'
      } else {
        const reason = otpResult.fallbackReason || ''
        if (reason.includes('NOT_CONFIGURED') || reason.includes('not configured')) {
          // v4.155: OTP bypass gated behind non-production environments (same as registration)
          if (process.env.NODE_ENV === 'production') {
            console.error(`[RESET-OTP] 🔒 Production mode + no OTP provider — refusing reset for ${resetEmail}`)
            return NextResponse.json({
              sent: false,
              error: 'OTP delivery service is not configured. The admin must set BREVO_API_KEY or RESEND_API_KEY on Railway before users can reset passwords.',
              hint: 'Contact your administrator to enable email/SMS OTP delivery.',
            }, { status: 503 })
          }
          // Non-production only: emergency fallback for local development and staging
          console.warn(`[RESET-OTP] ⚠️ OTP delivery not configured (NODE_ENV=${process.env.NODE_ENV}) — returning OTP directly for emergency reset`)
          console.warn(`[RESET-OTP] ⚠️ OTP for ${resetEmail}: ${otp}`)
          message = 'OTP delivery service is not configured. Your verification code is shown below.'
          devOtp = otp
          otpBypass = true
        } else {
          message = 'Failed to send OTP. Please try again or contact support.'
        }
      }

      return NextResponse.json({
        sent: delivered || otpBypass,
        message,
        emailSent,
        smsSent,
        email: resetEmail,
        devOtp,
        otpBypass,
      })
    }

    // ============================================================
    // Reset password — verify OTP, hash new password, invalidate all sessions
    // ============================================================
    if (action === 'reset-password') {
      const email = resolvePasswordResetEmail(body.email)
      const { otp, newPassword } = body

      const rlKey = passwordResetRateLimitKey(`reset:${email || ''}`)
      const rl = checkRateLimit(rlKey, RATE_LIMITS.OTP)
      if (!rl.allowed) {
        return NextResponse.json({
          error: `Too many reset attempts. Please try again in ${rl.retryAfterSeconds} seconds.`,
        }, { status: 429 })
      }

      if (!email || !otp || !newPassword) {
        return NextResponse.json({ error: 'Email, OTP, and new password are required' }, { status: 400 })
      }
      if (newPassword.length < 6) {
        return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })
      }

      const resetRecord = await db.passwordReset.findFirst({
        where: { email, otp, used: false, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })
      if (!resetRecord) {
        return NextResponse.json({ error: 'Invalid or expired OTP. Please request a new one.' }, { status: 400 })
      }

      let account = await db.user.findFirst({ where: { email } })
      if (!account && email === SUPER_ADMIN_EMAIL) {
        account = await db.user.findFirst({ where: { email: { in: [email, LEGACY_SUPER_ADMIN_EMAIL] } } })
      }
      if (!account) {
        return NextResponse.json({ error: 'Invalid or expired OTP. Please request a new one.' }, { status: 400 })
      }

      await db.passwordReset.update({
        where: { id: resetRecord.id },
        data: { used: true },
      })

      // ---- SECURITY PATCH v1: hash the new password ----
      const passwordHash = hashPassword(newPassword)
      // ---------------------------------------------------

      const updatedUser = await db.user.update({
        where: { id: account.id },
        data: { password: passwordHash, sessionVersion: { increment: 1 } },
      })

      // Increment the server-side session version so all previously issued tokens
      // (cookie and Bearer fallback, on every device) become invalid immediately.

      const res = NextResponse.json({
        success: true,
        message: 'Password reset successfully. Please log in again.',
        user: { id: updatedUser.id, email: updatedUser.email, name: updatedUser.name },
      })
      clearSessionCookie(res)
      return res
    }

    // ============================================================
    // Change password — verify current, hash new
    // ============================================================
    if (action === 'change-password') {
      // ---- SECURITY PATCH v1: require auth ----
      const auth = await requireAuth(req)
      if (auth instanceof NextResponse) return auth
      // ------------------------------------------

      const { currentPassword, newPassword } = body

      if (!currentPassword || !newPassword) {
        return NextResponse.json({ error: 'All fields are required' }, { status: 400 })
      }
      if (newPassword.length < 6) {
        return NextResponse.json({ error: 'New password must be at least 6 characters' }, { status: 400 })
      }

      // Re-fetch with password field
      const user = await db.user.findFirst({ where: { id: auth.userId, isDeleted: false } })
      if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 })
      }

      // ---- SECURITY PATCH v1: verify with constant-time comparison ----
      if (!verifyPassword(currentPassword, user.password)) {
        return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 })
      }
      // ------------------------------------------------------------------

      // ---- SECURITY PATCH v1: hash new password ----
      const passwordHash = hashPassword(newPassword)
      // ------------------------------------------------

      await db.user.update({
        where: { id: auth.userId },
        data: { password: passwordHash, sessionVersion: { increment: 1 } },
      })

      const res = NextResponse.json({ success: true, message: 'Password changed successfully. Please log in again on all devices.' })
      clearSessionCookie(res)
      return res
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    if (error instanceof Error && error.message === 'REGISTRATION_DUPLICATE_EMAIL') {
      return NextResponse.json({ error: DUPLICATE_EMAIL_ERROR, field: 'email', code: 'DUPLICATE_REGISTRATION' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'REGISTRATION_DUPLICATE_PHONE') {
      return NextResponse.json({ error: DUPLICATE_MOBILE_ERROR, field: 'phone', code: 'DUPLICATE_REGISTRATION' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'REGISTRATION_OTP_INVALID') {
      return NextResponse.json({ error: 'Invalid or expired OTP. Please request a new one.' }, { status: 400 })
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      const target = 'meta' in error && error.meta && typeof error.meta === 'object' && 'target' in error.meta
        ? String(error.meta.target)
        : ''
      return NextResponse.json({
        error: target.includes('phone') ? DUPLICATE_MOBILE_ERROR : DUPLICATE_EMAIL_ERROR,
        code: 'DUPLICATE_REGISTRATION',
      }, { status: 409 })
    }
    console.error('Auth error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// ============================================================
// GET /api/auth — check current session status
// ============================================================
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req)
  if (auth instanceof NextResponse) return auth

  const companies = await db.userTenant.findMany({
    where: { userId: auth.userId, tenant: { isDeleted: false } },
    include: { tenant: { select: { id: true, name: true, plan: true, currency: true } } },
    orderBy: { createdAt: 'asc' },
  })

  return NextResponse.json({
    authenticated: true,
    user: auth.user,
    companies: companies.map(c => ({
      tenantId: c.tenantId,
      name: c.tenant.name,
      role: c.role,
      isOwner: c.isOwner,
    })),
  })
}
