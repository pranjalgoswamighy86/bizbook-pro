import test from 'node:test'
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import {
  validateTdsInput,
  postTdsJournal,
  reverseOriginalTdsJE,
  applyTdsSupplierSettlement,
  runTdsSerializableTransaction,
} from '../.test-build/tds-accounting.js'

const validInput = {
  date: new Date('2026-12-07T00:00:00.000Z'),
  partyName: 'Acme Supplier',
  partyPan: 'ABCDE1234F',
  section: '194C',
  natureOfPayment: 'Contract work',
  amount: 1000,
  tdsRate: 1,
  tdsAmount: 10,
  paymentMode: 'BANK',
}

test('TDS input validation rejects invalid deduction, PAN, and inconsistent rate', () => {
  assert.equal(validateTdsInput(validInput).tdsAmount, 10)
  assert.throws(() => validateTdsInput({ ...validInput, tdsAmount: 1001 }), /TDS_INVALID_DEDUCTION/)
  assert.throws(() => validateTdsInput({ ...validInput, partyPan: 'INVALID' }), /TDS_INVALID_PAN/)
  assert.throws(() => validateTdsInput({ ...validInput, tdsAmount: 20 }), /TDS_RATE_AMOUNT_MISMATCH/)
  assert.throws(() => validateTdsInput({ ...validInput, tdsRate: 101 }), /TDS_INVALID_RATE/)
})


test('TDS serializable transaction retries only PostgreSQL serialization failures', async () => {
  let attempts = 0
  const fakeClient = {
    async $transaction(work, options) {
      assert.equal(options.isolationLevel, 'Serializable')
      attempts += 1
      if (attempts < 3) {
        const error = new Error('serialization conflict')
        error.code = 'P2034'
        throw error
      }
      return work({ attempt: attempts })
    },
  }
  const result = await runTdsSerializableTransaction(fakeClient, async tx => tx.attempt)
  assert.equal(result, 3)
  assert.equal(attempts, 3)
})

test('TDS serializable transaction does not retry domain conflicts', async () => {
  let attempts = 0
  const fakeClient = {
    async $transaction() {
      attempts += 1
      throw new Error('TDS_SUBLEDGER_CONFLICT')
    },
  }
  await assert.rejects(runTdsSerializableTransaction(fakeClient, async () => true), /TDS_SUBLEDGER_CONFLICT/)
  assert.equal(attempts, 1)
})

const databaseUrl = process.env.BIZBOOK_TEST_DATABASE_URL
const safeTestUrl = (() => {
  if (!databaseUrl) return false
  try {
    const url = new URL(databaseUrl)
    return ['localhost', '127.0.0.1', '::1'].includes(url.hostname) && url.pathname === '/bizbook_test'
  } catch { return false }
})()

test('TDS posts balanced supplier settlement, scopes balances by tenant, and reverses once', {
  skip: !safeTestUrl ? 'Requires isolated localhost bizbook_test PostgreSQL database' : false,
}, async () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  let tenantId
  let otherTenantId
  try {
    const tenant = await prisma.tenant.create({ data: { name: `TDS integration ${suffix}` } })
    tenantId = tenant.id
    const otherTenant = await prisma.tenant.create({ data: { name: `Other TDS tenant ${suffix}` } })
    otherTenantId = otherTenant.id
    const creditor = await prisma.creditor.create({ data: { name: 'Acme Supplier', currentBalance: 1000, tenantId } })
    const party = await prisma.party.create({ data: { name: 'Acme Supplier', type: 'SUPPLIER', currentBalance: 1000, tenantId } })
    const foreignCreditor = await prisma.creditor.create({ data: { name: 'Acme Supplier', currentBalance: 5000, tenantId: otherTenantId } })

    // A TDS journal must not post against an unresolved supplier identity.
    await assert.rejects(
      prisma.$transaction(tx => applyTdsSupplierSettlement(tx, tenantId, 'Missing Supplier', 1000)),
      /TDS_SUPPLIER_NOT_FOUND/,
    )

    let recordId
    await runTdsSerializableTransaction(prisma, async tx => {
      const record = await tx.tDSRecord.create({ data: {
        ...validateTdsInput(validInput), tenantId, createdBy: null,
      } })
      recordId = record.id
      const journal = await postTdsJournal(tx, tenantId, null, record)
      const creditorId = await applyTdsSupplierSettlement(tx, tenantId, record.partyName, record.amount)
      await tx.tDSRecord.update({
        where: { id: record.id },
        data: { currentJournalEntryId: journal.id, creditorId },
      })
    })

    const persistedRecord = await prisma.tDSRecord.findUniqueOrThrow({ where: { id: recordId } })
    assert.equal(persistedRecord.creditorId, creditor.id)
    assert.equal((await prisma.creditor.findUniqueOrThrow({ where: { id: creditor.id } })).currentBalance, 0)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: party.id } })).currentBalance, 0)
    assert.equal((await prisma.creditor.findUniqueOrThrow({ where: { id: foreignCreditor.id } })).currentBalance, 5000)

    const journal = await prisma.journalEntry.findFirstOrThrow({
      where: { tenantId, sourceType: 'TDS', sourceId: recordId },
      include: { lines: { include: { account: true } } },
    })
    assert.equal(journal.lines.reduce((sum, line) => sum + line.debit, 0), 1000)
    assert.equal(journal.lines.reduce((sum, line) => sum + line.credit, 0), 1000)
    assert.equal(journal.lines.find(line => line.debit > 0).account.accountCode, '20100')
    assert.equal(journal.lines.find(line => line.credit > 0 && line.account.accountCode === '20300').credit, 10)
    assert.equal(journal.lines.find(line => line.credit > 0 && line.account.accountCode === '10200').credit, 990)

    // Supplier display names can change; a persisted tenant-scoped creditor ID
    // must still reverse the exact creditor rather than resolve by the old name.
    await prisma.creditor.update({ where: { id: creditor.id }, data: { name: 'Renamed Supplier' } })
    await runTdsSerializableTransaction(prisma, async tx => {
      await reverseOriginalTdsJE(tx, tenantId, null, recordId)
      await applyTdsSupplierSettlement(tx, tenantId, 'Acme Supplier', 1000, true, persistedRecord.creditorId)
    })
    assert.equal((await prisma.creditor.findUniqueOrThrow({ where: { id: creditor.id } })).currentBalance, 1000)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: party.id } })).currentBalance, 1000)

    // Editing the same TDS supplier after a creditor rename must reuse the
    // persisted creditor ID instead of silently skipping the creditor ledger.
    await runTdsSerializableTransaction(prisma, async tx => {
      const resolvedId = await applyTdsSupplierSettlement(tx, tenantId, 'Acme Supplier', 1000, false, persistedRecord.creditorId)
      assert.equal(resolvedId, creditor.id)
    })
    assert.equal((await prisma.creditor.findUniqueOrThrow({ where: { id: creditor.id } })).currentBalance, 0)
    assert.equal((await prisma.party.findUniqueOrThrow({ where: { id: party.id } })).currentBalance, 0)

    const reversalCount = await prisma.journalEntry.count({
      where: { tenantId, sourceType: 'MANUAL', reference: `REVERSAL-${journal.reference}` },
    })
    await assert.rejects(
      prisma.$transaction(tx => reverseOriginalTdsJE(tx, tenantId, null, recordId)),
      /TDS_JOURNAL_MISSING/,
    )
    assert.equal(await prisma.journalEntry.count({
      where: { tenantId, sourceType: 'MANUAL', reference: `REVERSAL-${journal.reference}` },
    }), reversalCount)
  } finally {
    const ids = [tenantId, otherTenantId].filter(Boolean)
    if (ids.length) {
      await prisma.journalEntry.deleteMany({ where: { tenantId: { in: ids } } })
      await prisma.tenant.deleteMany({ where: { id: { in: ids } } })
    }
    await prisma.$disconnect()
  }
})
