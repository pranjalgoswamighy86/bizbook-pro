import { roundTo2 } from '@/lib/gst-utils'
import { assertJEBalance } from '@/lib/je-balance'

const INVENTORY_ACCOUNT = { code: '10400', name: 'Inventory', type: 'Asset' } as const
const OPENING_EQUITY_ACCOUNT = { code: '30400', name: 'Opening Balance Equity', type: 'Equity' } as const

async function ensureAccount(tx: any, tenantId: string, config: typeof INVENTORY_ACCOUNT | typeof OPENING_EQUITY_ACCOUNT) {
  const existing = await tx.account.findFirst({
    where: { tenantId, accountCode: config.code },
  })
  if (existing) {
    if (existing.type !== config.type || !existing.isActive) {
      throw new Error('INVENTORY_OPENING_ACCOUNT_CONFIGURATION_INVALID')
    }
    return existing
  }
  return tx.account.create({
    data: {
      tenantId,
      accountCode: config.code,
      name: config.name,
      type: config.type,
      isActive: true,
    },
  })
}

/**
 * Post the initial inventory asset against Opening Balance Equity.
 * Called only for a newly created item through the manual inventory API.
 * Import flows that explicitly treat opening quantities as quantity/value-only
 * remain unchanged. The caller must include this helper in the item-create
 * transaction so the stock record and its opening journal cannot diverge.
 */
export async function postInventoryOpeningStockJE(
  tx: any,
  tenantId: string,
  userId: string | null,
  item: { id: string; name: string; openingStock: number; purchasePrice: number },
): Promise<void> {
  const quantity = Number(item.openingStock)
  const unitCost = Number(item.purchasePrice)
  if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(unitCost) || unitCost < 0) {
    throw new Error('INVENTORY_OPENING_VALUE_INVALID')
  }
  const value = roundTo2(quantity * unitCost)
  if (value <= 0) return

  const [inventory, equity] = await Promise.all([
    ensureAccount(tx, tenantId, INVENTORY_ACCOUNT),
    ensureAccount(tx, tenantId, OPENING_EQUITY_ACCOUNT),
  ])
  const lines = [
    { accountId: inventory.id, debit: value, credit: 0, description: `Opening inventory: ${item.name}` },
    { accountId: equity.id, debit: 0, credit: value, description: `Opening inventory offset: ${item.name}` },
  ]
  assertJEBalance(lines, `Inventory opening stock ${item.id}`)

  await tx.journalEntry.create({
    data: {
      entryDate: new Date(),
      reference: `OB-STOCK-${item.id.slice(0, 8)}`,
      description: `Opening inventory balance for ${item.name}`,
      sourceType: 'OPENING_STOCK',
      sourceId: item.id,
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: lines },
    },
  })
}
