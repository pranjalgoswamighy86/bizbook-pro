import test from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import {
  resolveReceiptSale,
  postReceiptJE,
  reverseOriginalReceiptJE,
  applyReceiptToDebtorAndSale,
  runReceiptSerializableTransaction,
} from '../.test-build/receipt-accounting.js'

const databaseUrl = process.env.BIZBOOK_TEST_DATABASE_URL
const safeTestUrl = (() => {
  if (!databaseUrl) return false
  try {
    const url = new URL(databaseUrl)
    return ['localhost', '127.0.0.1', '::1'].includes(url.hostname) && url.pathname === '/bizbook_test'
  } catch {
    return false
  }
})()

test('receipt accounting helpers preserve linked settlement and unlinked advance rules in PostgreSQL', {
  skip: !safeTestUrl ? 'Requires isolated localhost bizbook_test PostgreSQL database' : false,
}, async () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  let tenantId
  let otherTenantId
  try {
    const tenant = await prisma.tenant.create({ data: { name: `Receipt integration ${suffix}` } })
    tenantId = tenant.id
    const otherTenant = await prisma.tenant.create({ data: { name: `Other tenant ${suffix}` } })
    otherTenantId = otherTenant.id

    const sale = await prisma.sale.create({ data: {
      invoiceNumber: `INV-${suffix}`, date: new Date(), partyName: 'Acme Customer',
      items: '[]', subtotal: 100, totalAmount: 100, tenantId,
    } })
    const debtor = await prisma.debtor.create({ data: { name: 'Acme Customer', currentBalance: 100, tenantId } })
    const party = await prisma.party.create({ data: { name: 'Acme Customer', currentBalance: 100, tenantId } })

    await runReceiptSerializableTransaction(prisma, async tx => {
      const resolved = await resolveReceiptSale(tx, tenantId, 'Acme Customer', 40, sale.invoiceNumber)
      assert.equal(resolved.id, sale.id)
      const receipt = await tx.receipt.create({ data: {
        date: new Date(), partyName: 'Acme Customer', amount: 40,
        paymentMode: 'BANK', invoiceRef: sale.invoiceNumber, tenantId,
      } })
      await postReceiptJE(tx, tenantId, null, receipt, 40, 'BANK', receipt.date)
      await applyReceiptToDebtorAndSale(tx, tenantId, receipt.partyName, 40, receipt.invoiceRef)
    })

    const settledSale = await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })
    assert.equal(settledSale.amountReceived, 40)
    assert.equal(settledSale.paymentStatus, 'PARTIAL')
    assert.equal((await prisma.debtor.findUniqueOrThrow({ where: { id: debtor.id } })).currentBalance, 60)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: party.id } })).currentBalance, 60)

    const linkedJournal = await prisma.journalEntry.findFirstOrThrow({
      where: { tenantId, sourceType: 'RECEIPT' },
      include: { lines: { include: { account: true } } },
    })
    assert.equal(linkedJournal.lines.find(line => line.debit > 0)?.account.accountCode, '10200')
    assert.equal(linkedJournal.lines.find(line => line.credit > 0)?.account.accountCode, '10300')

    // A tenant cannot resolve another tenant's invoice reference.
    const foreignSale = await prisma.sale.create({ data: {
      invoiceNumber: `OTHER-${suffix}`, date: new Date(), partyName: 'Acme Customer',
      items: '[]', subtotal: 10, totalAmount: 10, tenantId: otherTenant.id,
    } })
    await assert.rejects(
      runReceiptSerializableTransaction(prisma, tx => resolveReceiptSale(tx, tenantId, 'Acme Customer', 1, foreignSale.invoiceNumber)),
      /RECEIPT_INVOICE_NOT_FOUND/,
    )

    // An unlinked receipt posts to the customer-advance liability and leaves receivables unchanged.
    let advanceId
    await runReceiptSerializableTransaction(prisma, async tx => {
      const advance = await tx.receipt.create({ data: {
        date: new Date(), partyName: 'Acme Customer', amount: 25,
        paymentMode: 'CASH', tenantId,
      } })
      advanceId = advance.id
      await postReceiptJE(tx, tenantId, null, advance, 25, 'CASH', advance.date)
    })
    const advanceJournal = await prisma.journalEntry.findFirstOrThrow({
      where: { tenantId, sourceType: 'RECEIPT', sourceId: advanceId },
      include: { lines: { include: { account: true } } },
    })
    assert.equal(advanceJournal.lines.find(line => line.credit > 0)?.account.accountCode, '20150')
    assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).amountReceived, 40)
    assert.equal((await prisma.debtor.findUniqueOrThrow({ where: { id: debtor.id } })).currentBalance, 60)

    // Reversal restores the linked invoice and customer sub-ledgers exactly once.
    await runReceiptSerializableTransaction(prisma, async tx => {
      await reverseOriginalReceiptJE(tx, tenantId, null, linkedJournal.sourceId)
      await applyReceiptToDebtorAndSale(tx, tenantId, 'Acme Customer', 40, sale.invoiceNumber, true)
    })
    assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).amountReceived, 0)
    assert.equal((await prisma.debtor.findUniqueOrThrow({ where: { id: debtor.id } })).currentBalance, 100)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: party.id } })).currentBalance, 100)
    const reversalCountBeforeRetry = await prisma.journalEntry.count({ where: { tenantId, sourceType: 'MANUAL', reference: `REVERSAL-${linkedJournal.reference}` } })
    await runReceiptSerializableTransaction(prisma, tx => reverseOriginalReceiptJE(tx, tenantId, null, linkedJournal.sourceId))
    const reversalCountAfterRetry = await prisma.journalEntry.count({ where: { tenantId, sourceType: 'MANUAL', reference: `REVERSAL-${linkedJournal.reference}` } })
    assert.equal(reversalCountAfterRetry, reversalCountBeforeRetry)

    // Legacy rows may have amountPaid populated while amountReceived is zero.
    // Receipt allocation must honor the higher settled amount and must not
    // overwrite the historical paid value with a lower amount.
    const legacySale = await prisma.sale.create({ data: {
      invoiceNumber: `LEGACY-${suffix}`, date: new Date(), partyName: 'Legacy Customer',
      items: '[]', subtotal: 100, totalAmount: 100, amountReceived: 0, amountPaid: 30, tenantId,
    } })
    const legacyDebtor = await prisma.debtor.create({ data: { name: 'Legacy Customer', currentBalance: 70, tenantId } })
    const legacyParty = await prisma.party.create({ data: { name: 'Legacy Customer', currentBalance: 70, tenantId } })
    await runReceiptSerializableTransaction(prisma, async tx => {
      const resolvedLegacy = await resolveReceiptSale(tx, tenantId, 'Legacy Customer', 70, legacySale.invoiceNumber)
      assert.equal(resolvedLegacy.id, legacySale.id)
      await applyReceiptToDebtorAndSale(tx, tenantId, 'Legacy Customer', 20, legacySale.invoiceNumber)
    })
    const legacyAfterReceipt = await prisma.sale.findUniqueOrThrow({ where: { id: legacySale.id } })
    assert.equal(legacyAfterReceipt.amountReceived, 50)
    assert.equal(legacyAfterReceipt.amountPaid, 50)
    assert.equal(legacyAfterReceipt.paymentStatus, 'PARTIAL')
    assert.equal((await prisma.debtor.findUniqueOrThrow({ where: { id: legacyDebtor.id } })).currentBalance, 50)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: legacyParty.id } })).currentBalance, 50)
    await assert.rejects(
      runReceiptSerializableTransaction(prisma, tx => resolveReceiptSale(tx, tenantId, 'Legacy Customer', 51, legacySale.invoiceNumber)),
      /RECEIPT_EXCEEDS_OUTSTANDING/,
    )
    await runReceiptSerializableTransaction(prisma, async tx => {
      await applyReceiptToDebtorAndSale(tx, tenantId, 'Legacy Customer', 20, legacySale.invoiceNumber, true)
    })
    const legacyAfterReversal = await prisma.sale.findUniqueOrThrow({ where: { id: legacySale.id } })
    assert.equal(legacyAfterReversal.amountReceived, 30)
    assert.equal(legacyAfterReversal.amountPaid, 30)
    assert.equal((await prisma.debtor.findUniqueOrThrow({ where: { id: legacyDebtor.id } })).currentBalance, 70)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: legacyParty.id } })).currentBalance, 70)

    // Overpayment and wrong-party allocations are rejected before posting.
    await assert.rejects(
      runReceiptSerializableTransaction(prisma, tx => resolveReceiptSale(tx, tenantId, 'Acme Customer', 101, sale.invoiceNumber)),
      /RECEIPT_EXCEEDS_OUTSTANDING/,
    )
    await assert.rejects(
      runReceiptSerializableTransaction(prisma, tx => resolveReceiptSale(tx, tenantId, 'Different Customer', 1, sale.invoiceNumber)),
      /RECEIPT_INVOICE_PARTY_MISMATCH/,
    )
  } finally {
    const cleanupIds = [tenantId, otherTenantId].filter(Boolean)
    if (cleanupIds.length) {
      await prisma.journalEntry.deleteMany({ where: { tenantId: { in: cleanupIds } } })
      await prisma.tenant.deleteMany({ where: { id: { in: cleanupIds } } })
    }
    await prisma.$disconnect()
  }
})
