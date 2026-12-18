import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuth, requireAuthAndTenant, requireTenantRole } from '@/lib/api-helpers'

/**
 * Autocomplete Index API
 *
 * Per spec Rule 3.1: "The moment a user confirms and commits an AI Smart
 * Import transaction, every saved text block must be indexed down to the
 * local database cache."
 *
 * Actions:
 *   GET  ?tenantId=X&fieldType=item_name&query=gar  → returns matching suggestions
 *   POST { action: 'save', tenantId, fieldType, value, source }
 *        → saves (or increments useCount if exists)
 *   POST { action: 'save-batch', tenantId, entries: [{fieldType, value, source}] }
 *        → saves multiple entries at once (called after AI import)
 *   POST { action: 'list', tenantId, fieldType }
 *        → returns all entries for a field type
 */

export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const tenantId = url.searchParams.get('tenantId') || ''
  const fieldType = url.searchParams.get('fieldType') || ''
  const query = url.searchParams.get('query') || ''
  const requestedLimit = Number.parseInt(url.searchParams.get('limit') || '20', 10)
  const limit = Number.isFinite(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 20
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(fieldType)) {
    return NextResponse.json({ error: 'Invalid fieldType' }, { status: 400 })
  }
  if (query.length > 200) return NextResponse.json({ error: 'Query is too long' }, { status: 400 })

  if (!tenantId || !fieldType) {
    return NextResponse.json({ error: 'tenantId and fieldType are required' }, { status: 400 })
  }

  // Auth check
  const auth = await requireAuthAndTenant(req, tenantId)
  if (auth instanceof NextResponse) return auth

  // Query the autocomplete index
  // Filter by tenantId + fieldType + value starts with query (case-insensitive)
  // Order by lastUsedAt desc (most recent first), then useCount desc
  const where: any = { tenantId: auth.tenantId, fieldType }
  if (query) {
    where.value = { startsWith: query, mode: 'insensitive' }
  }

  const entries = await db.autocompleteIndex.findMany({
    where,
    orderBy: [{ lastUsedAt: 'desc' }, { useCount: 'desc' }],
    take: limit,
    select: { id: true, value: true, useCount: true, source: true, lastUsedAt: true },
  })

  return NextResponse.json({
    suggestions: entries.map(e => e.value),
    entries,
  })
}

export async function POST(req: NextRequest) {
  try {
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const parsedBody: unknown = await req.json()
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 })
    }
    const body = parsedBody as Record<string, any>
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'tenantId is required' }, { status: 400 })
    }

    // Auth check
    const auth = await requireAuthAndTenant(req, tenantId)
    if (auth instanceof NextResponse) return auth

    if (action === 'save' || action === 'save-batch') {
      const writeAccess = await requireTenantRole(auth.userId, auth.tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (writeAccess instanceof NextResponse) return writeAccess
    }

    // === SAVE a single value ===
    if (action === 'save') {
      const { fieldType, value, source } = body
      if (typeof fieldType !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(fieldType) || typeof value !== 'string' || !value.trim()) {
        return NextResponse.json({ error: 'A valid fieldType and value are required' }, { status: 400 })
      }

      const cleanValue = value.trim()
      if (cleanValue.length > 500) return NextResponse.json({ error: 'Autocomplete value must not exceed 500 characters' }, { status: 400 })
      if (!cleanValue) {
        return NextResponse.json({ success: true, skipped: true })
      }

      await db.autocompleteIndex.upsert({
        where: { tenantId_fieldType_value: { tenantId: auth.tenantId, fieldType, value: cleanValue } },
        update: {
          useCount: { increment: 1 },
          lastUsedAt: new Date(),
          ...(source === 'ai_import' ? { source: 'ai_import' } : {}),
        },
        create: {
          tenantId: auth.tenantId,
          fieldType,
          value: cleanValue,
          source: source === 'ai_import' ? 'ai_import' : 'manual',
        },
      })

      return NextResponse.json({ success: true })
    }

    // === SAVE BATCH (called after AI import — saves all extracted text strings) ===
    if (action === 'save-batch') {
      const { entries } = body as { entries: Array<{ fieldType: string; value: string; source?: string }> }
      if (!Array.isArray(entries)) {
        return NextResponse.json({ error: 'entries must be an array' }, { status: 400 })
      }
      if (entries.length > 250) {
        return NextResponse.json({ error: 'A maximum of 250 autocomplete entries can be saved at once' }, { status: 413 })
      }
      if (entries.length === 0) return NextResponse.json({ success: true, saved: 0 })

      let saved = 0
      for (const entry of entries) {
        if (!entry || typeof entry.fieldType !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(entry.fieldType) || typeof entry.value !== 'string') continue
        const cleanValue = entry.value.trim()
        if (!cleanValue || cleanValue.length > 500) continue

        await db.autocompleteIndex.upsert({
          where: { tenantId_fieldType_value: { tenantId: auth.tenantId, fieldType: entry.fieldType, value: cleanValue } },
          update: {
            useCount: { increment: 1 },
            lastUsedAt: new Date(),
            ...(entry.source === 'ai_import' ? { source: 'ai_import' } : {}),
          },
          create: {
            tenantId: auth.tenantId,
            fieldType: entry.fieldType,
            value: cleanValue,
            source: entry.source === 'manual' ? 'manual' : 'ai_import',
          },
        })
        saved++
      }

      console.log(`[AUTOCOMPLETE] Saved ${saved} autocomplete entries for tenant ${auth.tenantId}`)
      return NextResponse.json({ success: true, saved })
    }

    // === LIST all entries for a field type ===
    if (action === 'list') {
      const { fieldType } = body as Record<string, any>
      if (typeof fieldType !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(fieldType)) {
        return NextResponse.json({ error: 'fieldType is required' }, { status: 400 })
      }

      const entries = await db.autocompleteIndex.findMany({
        where: { tenantId: auth.tenantId, fieldType },
        orderBy: [{ lastUsedAt: 'desc' }, { useCount: 'desc' }],
        take: 100,
        select: { id: true, value: true, useCount: true, source: true, lastUsedAt: true },
      })

      return NextResponse.json({ entries })
    }

    return NextResponse.json({ error: 'Invalid action. Use: save, save-batch, list' }, { status: 400 })
  } catch (error) {
    console.error('Autocomplete API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
