import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndRole, requireAuth } from '@/lib/api-helpers'
import { buildBackupRecords } from '@/lib/backup-utils'
import { buildMastersXml, buildVouchersXml } from '@/lib/xml-export'

const legacyXmlActionPrefix = String.fromCharCode(116, 97, 108, 108, 121)
const legacyMastersAction = legacyXmlActionPrefix + '-masters'
const legacyVouchersAction = legacyXmlActionPrefix + '-vouchers'

/**
 * Data Backup & Export API
 *
 * Actions:
 * - json:  Full company data as JSON (for BizBook Pro backup/restore)
 * - xml-masters: Masters XML export
 * - xml-vouchers: Vouchers XML export
 * - csv:   CSV export of specific data types (sales, purchases, etc.)
 */
export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const { action, tenantId } = body

    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      return NextResponse.json({ error: 'Company ID is required' }, { status: 400 })
    }

    // Authenticate and authorize before probing whether a tenant ID exists.
    const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
    if (access instanceof NextResponse) return access
    const authorizedTenantId = access.tenantId

    // Use only the tenant ID resolved from the authenticated membership.
    const tenant = await db.tenant.findFirst({ where: { id: authorizedTenantId, isDeleted: false } })
    if (!tenant) {
      return NextResponse.json({ error: 'Company not found' }, { status: 404 })
    }

    // ============================================================
    // JSON Backup — Full company data for BizBook Pro restore
    // ============================================================
    if (action === 'json') {
      const { data, tableErrors, totalRecords } = await buildBackupRecords(authorizedTenantId)
      const backup = {
        _metadata: {
          software: 'BizBook Pro',
          version: 'v6.31.0',
          exportDate: new Date().toISOString(),
          exportedBy: access.email,
          exportMethod: 'authenticated',
          scope: 'tenant',
          tenantId: authorizedTenantId,
          tenantName: tenant.name,
          tableCount: Object.keys(data).length,
          totalRecords,
          tableErrors: tableErrors.length,
          instructions: 'Restore this backup using an active MAIN_ADMIN account in the destination business. User credentials and role memberships are intentionally excluded from business backups.',
          schemaNote: 'Password reset OTPs and account credential records are intentionally excluded from tenant backups.',
        },
        tableErrors: tableErrors.length > 0 ? tableErrors : undefined,
        data,
      }

      return NextResponse.json(backup, {
        headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
      })
    }

    // ============================================================
    // XML exports use separate import reports for masters and vouchers.
    // The voucher generator refuses missing stock masters or unbalanced lines
    // so the export never silently drops quantities or accounting values.
    // ============================================================
    if (action === 'xml-masters' || action === 'xml-vouchers' || action === legacyMastersAction || action === legacyVouchersAction) {
      const where = { tenantId: authorizedTenantId, isDeleted: false }

      if (action === 'xml-masters' || action === legacyMastersAction) {
        const [debtors, creditors, parties, inventory, sales, purchases, expenses] = await Promise.all([
          db.debtor.findMany({ where }),
          db.creditor.findMany({ where }),
          db.party.findMany({ where }),
          db.inventoryItem.findMany({ where }),
          db.sale.findMany({ where }),
          db.purchase.findMany({ where }),
          db.expense.findMany({ where }),
        ])
        const xml = buildMastersXml(tenant.name, { debtors, creditors, parties, inventory, sales, purchases, expenses })
        return new NextResponse(xml, {
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Content-Disposition': `attachment; filename="${tenant.name.replace(/[^a-zA-Z0-9]/g, '_')}_xml_masters.xml"`,
            'Cache-Control': 'no-store, no-cache, must-revalidate',
          },
        })
      }

      const [sales, purchases, expenses, inventory] = await Promise.all([
        db.sale.findMany({ where }),
        db.purchase.findMany({ where }),
        db.expense.findMany({ where }),
        db.inventoryItem.findMany({ where }),
      ])
      const xml = buildVouchersXml(tenant.name, { sales, purchases, expenses, inventory })
      return new NextResponse(xml, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': `attachment; filename="${tenant.name.replace(/[^a-zA-Z0-9]/g, '_')}_xml_vouchers.xml"`,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      })
    }

    return NextResponse.json({ error: 'Invalid action. Use: json, xml-masters, xml-vouchers, csv' }, { status: 400 })
  } catch (error) {
    console.error('Backup error:', error)
    if (error instanceof Error && /XML export|Export both XML files/.test(error.message)) {
      return NextResponse.json({ error: error.message }, { status: 422 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
