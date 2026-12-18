import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth, requireAuthAndRole, writeAuditLog } from '@/lib/api-helpers'

// Repairs owner-role metadata within the authenticated tenant only.
// Subscription balances are intentionally outside this operation.
export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const { action, tenantId } = body

    if (action !== 'repair-owner-roles') {
      return NextResponse.json({ error: 'Invalid action. Use: repair-owner-roles' }, { status: 400 })
    }

    const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
    if (access instanceof NextResponse) return access

    // Read and repair under one transaction. Conditional updates make retries safe
    // and prevent overwriting a role that another administrator has already fixed.
    const repaired = await db.$transaction(async (tx) => {
      const owners = await tx.userTenant.findMany({
        where: { tenantId: access.tenantId, isOwner: true, role: { not: 'MAIN_ADMIN' } },
        include: { user: { select: { id: true, email: true } }, tenant: { select: { name: true } } },
      })

      let count = 0
      const names: string[] = []
      for (const owner of owners) {
        const membershipUpdate = await tx.userTenant.updateMany({
          where: { id: owner.id, tenantId: access.tenantId, isOwner: true, role: { not: 'MAIN_ADMIN' } },
          data: { role: 'MAIN_ADMIN' },
        })
        if (membershipUpdate.count !== 1) continue

        // Keep the tenant predicate in the unique update itself: a stale or
        // cross-tenant identity must fail the transaction rather than be changed.
        await tx.user.update({
          where: { id: owner.userId, tenantId: access.tenantId },
          data: { role: 'MAIN_ADMIN' },
        })
        count += 1
        names.push(`${owner.user.email} in ${owner.tenant.name}`)
      }
      return { count, names }
    })

    if (repaired.count > 0) {
      await writeAuditLog({
        tenantId: access.tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'UPDATE',
        entityType: 'SystemRepair',
        entityId: 'owner-roles',
        entityName: `Repaired ${repaired.count} owner role(s).`,
        changes: { repairedOwners: repaired.names },
      })
    }

    return NextResponse.json({
      success: true,
      fixedOwners: repaired.count,
      message: `Repaired ${repaired.count} owner role(s). Subscription balances were not changed.`,
    })
  } catch (error) {
    console.error('Repair error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
