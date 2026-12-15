import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/app/api/analyze-invoice/route.ts', 'utf8')
const autoSaveStart = source.indexOf('// ===== AUTO-SAVE MODE =====')
const autoSaveEnd = source.indexOf('// Default: return analysis for form auto-population', autoSaveStart)
const autoSave = source.slice(autoSaveStart, autoSaveEnd)

test('AI invoice purchase and all side effects use one database transaction', () => {
  assert.match(autoSave, /db\.\$transaction\(async \(tx\) =>/)
  assert.match(autoSave, /tx\.purchase\.create/)
  assert.match(autoSave, /tx\.inventoryItem\.findMany/)
  assert.match(autoSave, /tx\.inventoryItem\.updateMany/)
  assert.match(autoSave, /tx\.inventoryItem\.create/)
  assert.match(autoSave, /postPurchaseJE\(tx,/)
  assert.match(autoSave, /tx\.auditLog\.create/)
  assert.doesNotMatch(autoSave, /db\.purchase\.create/)
  assert.doesNotMatch(autoSave, /db\.inventoryItem\.(findMany|update|create)/)
})

test('AI invoice purchase updates supplier creditor and Party balances atomically in the transaction', () => {
  assert.match(autoSave, /tx\.creditor\.findFirst/)
  assert.match(autoSave, /tx\.creditor\.updateMany/)
  assert.match(autoSave, /tx\.creditor\.create/)
  assert.match(autoSave, /tx\.party\.findFirst/)
  assert.match(autoSave, /tx\.party\.updateMany/)
  assert.match(autoSave, /tx\.party\.create/)
  assert.match(autoSave, /currentBalance: \{ increment: normalizedTotalAmount \}/)
  assert.match(autoSave, /tenantId: authorizedTenantId, isDeleted: false/)
  assert.match(autoSave, /AI_INVOICE_LEDGER_CONFLICT/)
  assert.doesNotMatch(autoSave, /currentBalance: roundTo2\(existingCreditor\.currentBalance \+ normalizedTotalAmount\)/)
  assert.match(autoSave, /type: 'SUPPLIER'/)
})

test('AI invoice auto-save preserves canonical purchase payment semantics', () => {
  assert.match(autoSave, /paymentStatus: isCashPurchase \? 'PAID' : 'UNPAID'/)
  assert.match(autoSave, /amountPaid,/)
  assert.match(autoSave, /if \(purchase\.amountPaid > 0\)[\s\S]*?tx\.payment\.create/)
  assert.match(autoSave, /paymentMode: isCashPurchase \? 'CASH' : 'BANK'/)
})

test('AI invoice auto-save triggers tenant backup only after its transaction commits', () => {
  assert.match(source, /import \{ triggerAutoBackup \} from '@\/lib\/auto-backup'/)
  const transactionEnd = source.indexOf("        }, { isolationLevel: 'Serializable' })\n\n        // Match normal purchase creation", autoSaveStart)
  const backupCall = source.indexOf("triggerAutoBackup(authorizedTenantId, 'purchase:create:ai-invoice')", autoSaveStart)
  assert.ok(transactionEnd >= 0, 'backup call must follow transaction closure')
  assert.ok(backupCall > transactionEnd, 'backup must run after successful transaction commit')
})
