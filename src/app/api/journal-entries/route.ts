import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { assertJEBalance } from '@/lib/je-balance'
import { roundTo2 } from '@/lib/gst-utils'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

// Journal Entries API — Double-entry bookkeeping core
export async function POST(req: NextRequest) {
  try {
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'No business selected' }, { status: 400 })
    }

    if (action === 'create') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { entryDate, reference, description, lines, sourceType, sourceId } = body

      // Manual-entry clients cannot label arbitrary journals as a source-owned
      // transaction or opening-balance entry.
      if ((sourceType && sourceType !== 'MANUAL') || sourceId) {
        return NextResponse.json({ error: 'Manual journal entries cannot claim a protected source type or source ID.' }, { status: 400 })
      }

      if (!entryDate || !description || !lines || !Array.isArray(lines) || lines.length < 2) {
        return NextResponse.json({ error: 'Entry date, description, and at least 2 lines are required' }, { status: 400 })
      }

      const normalizedLines = lines.map((line: any) => ({
        accountId: typeof line?.accountId === 'string' ? line.accountId.trim() : '',
        debit: line?.debit === undefined || line?.debit === null || line?.debit === '' ? 0 : Number(line.debit),
        credit: line?.credit === undefined || line?.credit === null || line?.credit === '' ? 0 : Number(line.credit),
        description: typeof line?.description === 'string' ? line.description.trim() : null,
      }))
      try {
        assertJEBalance(normalizedLines, 'Manual journal entry')
      } catch (error) {
        return NextResponse.json({
          error: error instanceof Error ? error.message : 'Journal entry must have exactly balanced debit and credit amounts.',
          code: 'JOURNAL_ENTRY_INVALID_BALANCE',
        }, { status: 400 })
      }

      const parsedEntryDate = new Date(entryDate)
      if (Number.isNaN(parsedEntryDate.getTime())) {
        return NextResponse.json({ error: 'Entry date must be a valid date.' }, { status: 400 })
      }

      // Validate all account IDs exist
      const accountIds = [...new Set(normalizedLines.map((l: { accountId: string }) => l.accountId))]
      const accounts = await db.account.findMany({ where: { id: { in: accountIds }, tenantId: access.tenantId } })
      if (accounts.length !== accountIds.length) {
        const foundIds = new Set(accounts.map(a => a.id))
        const missing = accountIds.filter((id: string) => !foundIds.has(id))
        return NextResponse.json({ error: `Invalid account IDs: ${missing.join(', ')}` }, { status: 400 })
      }

      // Check for inactive accounts
      const inactiveAccounts = accounts.filter(a => !a.isActive)
      if (inactiveAccounts.length > 0) {
        return NextResponse.json({
          error: `Inactive accounts used: ${inactiveAccounts.map(a => a.name).join(', ')}. Reactivate them first.`
        }, { status: 400 })
      }

      const entry = await db.$transaction(async (tx) => {
        const created = await tx.journalEntry.create({
          data: {
            entryDate: parsedEntryDate,
            reference: reference || null,
            description,
            sourceType: 'MANUAL',
            sourceId: null,
            isPosted: true,
            tenantId: access.tenantId,
            createdBy: access.userId,
            lines: {
              create: normalizedLines.map((l: { accountId: string; debit: number; credit: number; description?: string | null }) => ({
                accountId: l.accountId,
                debit: l.debit,
                credit: l.credit,
                description: l.description || null,
              }))
            }
          },
          include: { lines: { include: { account: true } } }
        })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user?.name || 'Unknown',
            action: 'CREATE',
            entityType: 'JournalEntry',
            entityId: created.id,
            entityName: created.reference || created.description,
            changes: JSON.stringify({
              entryDate: created.entryDate,
              reference: created.reference,
              description: created.description,
              lineCount: created.lines.length,
              totalDebits: roundTo2(normalizedLines.reduce((sum, line) => sum + line.debit, 0)),
              totalCredits: roundTo2(normalizedLines.reduce((sum, line) => sum + line.credit, 0)),
              lines: normalizedLines.map(line => ({
                accountId: line.accountId, debit: line.debit, credit: line.credit,
                description: line.description,
              })),
            }),
          },
        })
        return created
      })

      return NextResponse.json({ entry })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { startDate, endDate, search, sourceType, accountId } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId }

      if (startDate && endDate) {
        where.entryDate = { gte: new Date(startDate), lt: new Date(endDate) }
      }
      if (search) {
        where.OR = [
          { description: { contains: search } },
          { reference: { contains: search } },
        ]
      }
      if (sourceType) {
        where.sourceType = sourceType
      }
      if (accountId) {
        where.lines = { some: { accountId } }
      }

      const entries = await db.journalEntry.findMany({
        where,
        include: {
          lines: {
            include: { account: true },
            orderBy: { id: 'asc' as const }
          }
        },
        orderBy: { entryDate: 'desc' },
      })

      return NextResponse.json({ entries })
    }

    if (action === 'get') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { id } = body
      if (!id) return NextResponse.json({ error: 'Entry ID required' }, { status: 400 })

      const entry = await db.journalEntry.findUnique({
        where: { id },
        include: { lines: { include: { account: true }, orderBy: { id: 'asc' as const } } }
      })

      if (!entry || entry.tenantId !== access.tenantId) {
        return NextResponse.json({ error: 'Entry not found' }, { status: 404 })
      }

      return NextResponse.json({ entry })
    }

    if (action === 'reverse') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      // Reversals are immutable, but the operation itself must be idempotent.
      // A retry or concurrent double-click must never post a second reversal.
      const { id, reason } = body
      if (!id) return NextResponse.json({ error: 'Entry ID required' }, { status: 400 })

      const reversalResult = await db.$transaction(async (tx) => {
        const originalEntry = await tx.journalEntry.findFirst({
          where: { id, tenantId: access.tenantId },
          include: { lines: true },
        })

        if (!originalEntry) return { error: 'NOT_FOUND' as const }

        // Opening-balance journals are controlled by their debtor/creditor
        // source records. Reversing them directly would desynchronize GL from
        // the sub-ledger, and reversing that reversal would recreate the same
        // mismatch in the opposite direction.
        if (originalEntry.sourceType === 'OPENING_BALANCE') {
          return { error: 'SOURCE_CONTROLLED_OPENING_BALANCE' as const }
        }
        if (originalEntry.sourceType === 'MANUAL' && originalEntry.sourceId) {
          const reversedSource = await tx.journalEntry.findFirst({
            where: { id: originalEntry.sourceId, tenantId: access.tenantId },
            select: { sourceType: true },
          })
          if (reversedSource?.sourceType === 'OPENING_BALANCE') {
            return { error: 'SOURCE_CONTROLLED_OPENING_BALANCE' as const }
          }
        }
        if (!originalEntry.isPosted) return { error: 'UNPOSTED' as const }
        if (originalEntry.lines.length < 2) return { error: 'INVALID_LINES' as const }

        const invalidLine = originalEntry.lines.some((line) => {
          const debit = Number(line.debit)
          const credit = Number(line.credit)
          return !Number.isFinite(debit) || !Number.isFinite(credit)
            || debit < 0 || credit < 0
            || (debit > 0 && credit > 0)
        })
        if (invalidLine) return { error: 'INVALID_LINES' as const }

        const originalLines = originalEntry.lines.map((line) => ({
          accountId: line.accountId,
          debit: roundTo2(Number(line.debit)),
          credit: roundTo2(Number(line.credit)),
          description: line.description ?? undefined,
        }))
        try {
          assertJEBalance(originalLines, `Journal entry ${originalEntry.id} reversal`)
        } catch {
          return { error: 'UNBALANCED' as const }
        }

        // New reversals carry sourceId=original.id. Also recognize legacy
        // reversals (which had no sourceId) by matching their swapped lines.
        const existingBySource = await tx.journalEntry.findFirst({
          where: { tenantId: access.tenantId, sourceType: 'MANUAL', sourceId: originalEntry.id },
          include: { lines: true },
        })
        if (existingBySource) return { entry: existingBySource, alreadyReversed: true as const }

        const legacyReference = `REVERSAL-${originalEntry.reference || originalEntry.id.slice(0, 8)}`
        const possibleLegacyReversals = await tx.journalEntry.findMany({
          where: {
            tenantId: access.tenantId,
            sourceType: 'MANUAL',
            reference: { in: [legacyReference, `REVERSAL-${originalEntry.id}`] },
          },
          include: { lines: true },
        })
        const isExactLegacyReversal = possibleLegacyReversals.find((candidate) => {
          if (candidate.lines.length !== originalLines.length) return false
          const expected = originalLines.map((line) =>
            `${line.accountId}:${line.credit.toFixed(2)}:${line.debit.toFixed(2)}`,
          ).sort()
          const actual = candidate.lines.map((line) =>
            `${line.accountId}:${roundTo2(Number(line.debit)).toFixed(2)}:${roundTo2(Number(line.credit)).toFixed(2)}`,
          ).sort()
          return expected.every((line, index) => line === actual[index])
        })
        if (isExactLegacyReversal) {
          return { entry: isExactLegacyReversal, alreadyReversed: true as const }
        }

        const reversalLines = originalLines.map((line) => ({
          accountId: line.accountId,
          debit: line.credit,
          credit: line.debit,
          description: `Reversal: ${line.description || ''}`,
        }))
        assertJEBalance(reversalLines, `Reversal of journal entry ${originalEntry.id}`)

        const reverseEntry = await tx.journalEntry.create({
          data: {
            entryDate: new Date(),
            reference: `REVERSAL-${originalEntry.id}`,
            description: reason || `Reversal of entry: ${originalEntry.description}`,
            sourceType: 'MANUAL',
            sourceId: originalEntry.id,
            isPosted: true,
            tenantId: access.tenantId,
            createdBy: access.userId,
            lines: { create: reversalLines },
          },
          include: { lines: { include: { account: true } } },
        })
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user?.name || 'Unknown',
            action: 'CREATE',
            entityType: 'JournalEntry',
            entityId: reverseEntry.id,
            entityName: reverseEntry.reference || reverseEntry.description,
            changes: JSON.stringify({
              reversalOf: originalEntry.id,
              reason: reason || null,
              lineCount: reversalLines.length,
              totalDebits: roundTo2(reversalLines.reduce((sum, line) => sum + line.debit, 0)),
              totalCredits: roundTo2(reversalLines.reduce((sum, line) => sum + line.credit, 0)),
            }),
          },
        })
        return { entry: reverseEntry, alreadyReversed: false as const }
      }, { isolationLevel: 'Serializable' })

      if ('error' in reversalResult) {
        if (reversalResult.error === 'NOT_FOUND') return NextResponse.json({ error: 'Entry not found' }, { status: 404 })
        if (reversalResult.error === 'UNPOSTED') return NextResponse.json({ error: 'Cannot reverse an unposted entry' }, { status: 400 })
        if (reversalResult.error === 'SOURCE_CONTROLLED_OPENING_BALANCE') {
          return NextResponse.json({
            error: 'Opening-balance entries are controlled by the debtor or creditor ledger. Change the source balance and run reconciliation instead.',
            code: 'OPENING_BALANCE_JOURNAL_SOURCE_CONTROLLED',
          }, { status: 409 })
        }
        if (reversalResult.error === 'UNBALANCED') return NextResponse.json({ error: 'Cannot reverse an unbalanced journal entry. Correct the source entry first.', code: 'JOURNAL_ENTRY_UNBALANCED' }, { status: 422 })
        return NextResponse.json({ error: 'Cannot reverse a journal entry with invalid debit/credit lines.', code: 'JOURNAL_ENTRY_INVALID_LINES' }, { status: 422 })
      }

      return NextResponse.json({
        entry: reversalResult.entry,
        alreadyReversed: reversalResult.alreadyReversed,
      })
    }

    // Legacy auto-post handlers accepted sale/purchase amounts from the caller and bypassed the
    // atomic journal posting performed by the sales and purchases transaction APIs.
    if (action === 'auto-post-sale' || action === 'auto-post-purchase') {
      return NextResponse.json({
        error: 'This legacy action is disabled. Create or update the sale or purchase through its transaction API.',
        code: 'LEGACY_AUTO_POST_DISABLED',
      }, { status: 410 })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: unknown) {
    console.error('Journal entries error:', error)
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({
        error: 'The journal entry changed during reversal. Refresh and retry; no duplicate reversal was posted.',
        code: 'JOURNAL_REVERSAL_CONFLICT',
      }, { status: 409 })
    }
    return NextResponse.json({
      error: 'The journal entry request could not be completed. Please retry.',
      code: 'JOURNAL_ENTRY_REQUEST_FAILED',
    }, { status: 500 })
  }
}
