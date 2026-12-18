import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndRole, requireAuthAndTenant } from '@/lib/api-helpers'
import { assertJEBalance } from '@/lib/je-balance'
import { triggerAutoBackup } from '@/lib/auto-backup'

class BankApiError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message)
    this.name = 'BankApiError'
  }
}

function normalizeTransactionInput(raw: unknown, existing?: any) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BankApiError('A valid bank transaction object is required', 400)
  }
  const input = raw as Record<string, unknown>
  const dateValue = input.date ?? existing?.date
  const date = dateValue instanceof Date ? dateValue : new Date(String(dateValue ?? ''))
  if (!dateValue || Number.isNaN(date.getTime())) throw new BankApiError('A valid transaction date is required', 400)

  const description = String(input.description ?? existing?.description ?? '').trim()
  if (!description) throw new BankApiError('Transaction description is required', 400)

  const deposit = Number(input.deposit ?? existing?.deposit ?? 0)
  const withdrawal = Number(input.withdrawal ?? existing?.withdrawal ?? 0)
  const balance = Number(input.balance ?? existing?.balance ?? 0)
  if (![deposit, withdrawal, balance].every(Number.isFinite) || deposit < 0 || withdrawal < 0) {
    throw new BankApiError('Deposit, withdrawal and balance must be valid non-negative numbers', 400)
  }
  if ((deposit > 0 && withdrawal > 0) || (deposit === 0 && withdrawal === 0)) {
    throw new BankApiError('Enter either a positive deposit or a positive withdrawal, not both', 400)
  }

  const optionalText = (key: string) => {
    const value = input[key] ?? existing?.[key]
    return value == null || String(value).trim() === '' ? null : String(value).trim()
  }

  return {
    date,
    description,
    reference: optionalText('reference'),
    deposit,
    withdrawal,
    balance,
    category: optionalText('category'),
    bankName: optionalText('bankName'),
    accountNumber: optionalText('accountNumber'),
  }
}

async function writeBankAudit(tx: any, access: any, action: 'CREATE' | 'UPDATE' | 'DELETE', id: string, name: string, changes: Record<string, unknown>) {
  await tx.auditLog.create({
    data: {
      tenantId: access.tenantId,
      userId: access.userId,
      userName: access.user?.name || null,
      action,
      entityType: 'BankTransaction',
      entityId: id,
      entityName: name,
      changes: JSON.stringify(changes),
    },
  })
}

async function ensureBankJournalAccount(tx: any, tenantId: string, code: string, name: string, type: string) {
  let account = await tx.account.findFirst({ where: { tenantId, accountCode: code } })
  if (!account) {
    account = await tx.account.create({ data: { tenantId, accountCode: code, name, type, isActive: true } })
  } else if (!account.isActive || account.type !== type) {
    throw new BankApiError(`Bank reconciliation account ${code} is inactive or has the wrong account type`, 409)
  }
  return account
}

async function postBankReconciliationJournal(
  tx: any,
  tenantId: string,
  userId: string,
  transaction: any,
  matchType: 'sale' | 'purchase',
  reverse = false,
) {
  const sourceType = 'BANK_RECONCILIATION'
  const activeEntries = await tx.journalEntry.findMany({
    where: { tenantId, sourceType, sourceId: transaction.id },
    include: { lines: true },
    orderBy: { createdAt: 'asc' },
  })

  if (reverse) {
    if (activeEntries.length > 1) {
      throw new BankApiError('Multiple active bank reconciliation journal entries require manual review', 409)
    }
    const original = activeEntries[0]
    // Reconciliations created before this journal posting was added have no
    // source entry. Keep their existing unreconcile path available.
    if (!original) return null
    if (!original.isPosted || original.lines.length < 2 || original.lines.some((line: any) => {
      const debit = Number(line.debit)
      const credit = Number(line.credit)
      return !Number.isFinite(debit) || !Number.isFinite(credit)
        || debit < 0 || credit < 0 || (debit > 0 && credit > 0)
    })) {
      throw new BankApiError('Bank reconciliation journal entry is invalid; manual review is required', 409)
    }
    const originalLines = original.lines.map((line: any) => ({
      accountId: line.accountId,
      debit: Number(line.debit),
      credit: Number(line.credit),
      description: line.description ?? undefined,
    }))
    try {
      assertJEBalance(originalLines, `Bank reconciliation ${transaction.id}`)
    } catch {
      throw new BankApiError('Bank reconciliation journal entry is unbalanced; manual review is required', 409)
    }
    const reversalLines = originalLines.map((line: any) => ({
      accountId: line.accountId,
      debit: line.credit,
      credit: line.debit,
      description: `Reversal: ${line.description || ''}`,
    }))
    const claimed = await tx.journalEntry.updateMany({
      where: { id: original.id, tenantId, sourceType, sourceId: transaction.id },
      data: { sourceType: 'BANK_RECONCILIATION_REVERSED' },
    })
    if (claimed.count !== 1) {
      throw new BankApiError('Bank reconciliation journal entry changed concurrently; retry', 409)
    }
    await assertJEBalance(reversalLines, `Bank reconciliation reversal ${transaction.id}`)
    return tx.journalEntry.create({
      data: {
        entryDate: new Date(),
        reference: `REVERSAL-BANK/${transaction.id.slice(0, 8)}`,
        description: `Reversal of bank reconciliation ${transaction.description}`,
        sourceType: 'BANK_RECONCILIATION_REVERSAL',
        sourceId: transaction.id,
        isPosted: true,
        tenantId,
        createdBy: userId,
        lines: { create: reversalLines },
      },
      select: { id: true },
    })
  }

  if (activeEntries.length > 0) {
    throw new BankApiError('An active journal entry already exists for this bank transaction', 409)
  }
  const amount = Math.round((Number(matchType === 'sale' ? transaction.deposit : transaction.withdrawal) + Number.EPSILON) * 100) / 100
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new BankApiError('Bank reconciliation amount must be a positive valid number', 400)
  }

  const bankAccount = await ensureBankJournalAccount(tx, tenantId, '10200', 'Bank Account', 'Asset')
  const counterAccount = matchType === 'sale'
    ? await ensureBankJournalAccount(tx, tenantId, '10300', 'Accounts Receivable', 'Asset')
    : await ensureBankJournalAccount(tx, tenantId, '20100', 'Accounts Payable', 'Liability')
  const lines = matchType === 'sale'
    ? [
        { accountId: bankAccount.id, debit: amount, credit: 0, description: 'Bank deposit from reconciled sale' },
        { accountId: counterAccount.id, debit: 0, credit: amount, description: `Against sale ${transaction.matchedSaleId || ''}` },
      ]
    : [
        { accountId: counterAccount.id, debit: amount, credit: 0, description: `Against purchase ${transaction.matchedPurchaseId || ''}` },
        { accountId: bankAccount.id, debit: 0, credit: amount, description: 'Bank withdrawal for reconciled purchase' },
      ]
  assertJEBalance(lines, `Bank reconciliation ${transaction.id}`)
  return tx.journalEntry.create({
    data: {
      entryDate: transaction.date,
      reference: `BANK/${transaction.id.slice(0, 8)}`,
      description: matchType === 'sale'
        ? `Bank receipt from sale ${transaction.matchedSaleId || ''}`
        : `Bank payment for purchase ${transaction.matchedPurchaseId || ''}`,
      sourceType,
      sourceId: transaction.id,
      isPosted: true,
      tenantId,
      createdBy: userId,
      lines: { create: lines },
    },
    select: { id: true },
  })
}

/**
 * Apply a bank settlement to exactly one party sub-ledger row.
 * Missing, duplicate, or insufficient party balances are accounting conflicts.
 */
async function adjustPartyLedger(
  tx: any,
  ledger: 'debtor' | 'creditor',
  partyName: string,
  tenantId: string,
  amount: number,
  direction: 'decrease' | 'increase',
  partyLabel: 'Customer' | 'Supplier',
) {
  const matches = await tx[ledger].findMany({
    where: { name: partyName, tenantId, isDeleted: false },
    take: 2,
  })
  if (matches.length !== 1) {
    throw new BankApiError(
      matches.length === 0
        ? `${partyLabel} ledger record is missing; reconcile the party ledger before matching this bank transaction`
        : `Multiple ${partyLabel.toLowerCase()} ledger records match this name; resolve duplicates before bank reconciliation`,
      409,
    )
  }
  const record = matches[0]
  const currentBalance = Number(record.currentBalance)
  const normalizedAmount = Math.round((amount + Number.EPSILON) * 100) / 100
  if (!Number.isFinite(currentBalance) || !Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
    throw new BankApiError(`${partyLabel} ledger contains an invalid balance or settlement amount`, 409)
  }
  if (direction === 'decrease' && currentBalance + 0.001 < normalizedAmount) {
    throw new BankApiError(
      `${partyLabel} ledger balance ₹${currentBalance.toFixed(2)} is below the bank settlement ₹${normalizedAmount.toFixed(2)}; reconcile the ledger before continuing`,
      409,
    )
  }
  const delta = direction === 'decrease' ? -normalizedAmount : normalizedAmount
  const nextBalance = Math.round((currentBalance + delta + Number.EPSILON) * 100) / 100
  const changed = await tx[ledger].updateMany({
    where: {
      id: record.id, tenantId, isDeleted: false,
      version: record.version, currentBalance: record.currentBalance,
    },
    data: { currentBalance: nextBalance, version: { increment: 1 } },
  })
  if (changed.count !== 1) {
    throw new BankApiError(`${partyLabel} balance changed concurrently; refresh and retry bank reconciliation`, 409)
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // Reads remain available to tenant members. Financial mutations require a role
    // that is allowed to change ledger data; deletes and reconciliation reversals
    // are limited to administrators.
    const readActions = ['list', 'list-uploads', 'match-transactions']
    const createActions = ['create']
    const access = readActions.includes(action)
      ? await requireAuthAndTenant(req, tenantId)
      : await requireAuthAndRole(req, tenantId, createActions.includes(action)
        ? ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN']
        : ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
    if (access instanceof NextResponse) return access
    const tenant = access.tenantId

    if (action === 'list') {
      const where: Record<string, any> = { tenantId: tenant, isDeleted: false }
      if (body.startDate || body.endDate) {
        const start = body.startDate ? new Date(body.startDate) : undefined
        const end = body.endDate ? new Date(body.endDate) : undefined
        if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) {
          return NextResponse.json({ error: 'Invalid date range' }, { status: 400 })
        }
        if (start && end && start > end) return NextResponse.json({ error: 'Start date must be before end date' }, { status: 400 })
        where.date = { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) }
      }
      const search = typeof body.search === 'string' ? body.search.trim() : ''
      if (search) {
        where.OR = [
          { description: { contains: search } },
          { reference: { contains: search } },
          { category: { contains: search } },
          { bankName: { contains: search } },
          { accountNumber: { contains: search } },
        ]
      }
      const transactions = await db.bankTransaction.findMany({
        where,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      })
      return NextResponse.json({ transactions })
    }

    if (action === 'list-uploads') {
      const uploads = await db.bankStatementUpload.findMany({
        where: { tenantId: tenant, isDeleted: false },
        select: { id: true, fileName: true, fileType: true, status: true, transactionCount: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      })
      return NextResponse.json({ uploads })
    }

    if (action === 'create') {
      const data = normalizeTransactionInput(body.data)
      const transaction = await db.$transaction(async (tx) => {
        const created = await tx.bankTransaction.create({ data: { ...data, tenantId: tenant } })
        await writeBankAudit(tx, access, 'CREATE', created.id, created.description, {
          date: created.date, deposit: created.deposit, withdrawal: created.withdrawal,
          balance: created.balance, reference: created.reference,
        })
        return created
      })
      try { triggerAutoBackup(tenant, 'bank:create') } catch (error: any) { console.warn('[AutoBackup] bank:create failed:', error?.message) }
      return NextResponse.json({ transaction, success: true }, { status: 201 })
    }

    if (action === 'update') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      if (!id) return NextResponse.json({ error: 'A valid transaction ID is required' }, { status: 400 })
      const existing = await db.bankTransaction.findFirst({ where: { id, tenantId: tenant, isDeleted: false } })
      if (!existing) return NextResponse.json({ error: 'Bank transaction not found' }, { status: 404 })
      if (existing.isReconciled) return NextResponse.json({ error: 'Unreconcile this transaction before editing it' }, { status: 409 })
      const data = normalizeTransactionInput(body.data, existing)
      const transaction = await db.$transaction(async (tx) => {
        const changed = await tx.bankTransaction.updateMany({
          where: { id, tenantId: tenant, isDeleted: false, isReconciled: false, version: existing.version },
          data: { ...data, version: { increment: 1 } },
        })
        if (changed.count !== 1) throw new BankApiError('Bank transaction changed concurrently; refresh and retry', 409)
        const updated = await tx.bankTransaction.findFirst({ where: { id, tenantId: tenant, isDeleted: false } })
        if (!updated) throw new BankApiError('Bank transaction not found', 404)
        await writeBankAudit(tx, access, 'UPDATE', id, updated.description, { previous: existing, updated: data })
        return updated
      })
      try { triggerAutoBackup(tenant, 'bank:update') } catch (error: any) { console.warn('[AutoBackup] bank:update failed:', error?.message) }
      return NextResponse.json({ transaction, success: true })
    }

    if (action === 'delete') {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      if (!id) return NextResponse.json({ error: 'A valid transaction ID is required' }, { status: 400 })
      const existing = await db.bankTransaction.findFirst({ where: { id, tenantId: tenant, isDeleted: false } })
      if (!existing) return NextResponse.json({ error: 'Bank transaction not found' }, { status: 404 })
      if (existing.isReconciled) return NextResponse.json({ error: 'Unreconcile this transaction before archiving it' }, { status: 409 })
      await db.$transaction(async (tx) => {
        const deleted = await tx.bankTransaction.updateMany({
          where: { id, tenantId: tenant, isDeleted: false, isReconciled: false, version: existing.version },
          data: { isDeleted: true, deletedAt: new Date(), version: { increment: 1 } },
        })
        if (deleted.count !== 1) throw new BankApiError('Bank transaction changed concurrently; refresh and retry', 409)
        await writeBankAudit(tx, access, 'DELETE', id, existing.description, { archived: true })
      })
      try { triggerAutoBackup(tenant, 'bank:delete') } catch (error: any) { console.warn('[AutoBackup] bank:delete failed:', error?.message) }
      return NextResponse.json({ success: true })
    }

    if (action === 'match-transactions') {
      const transactionId = typeof body.transactionId === 'string' ? body.transactionId.trim() : ''
      if (!transactionId) return NextResponse.json({ error: 'transactionId is required' }, { status: 400 })
      const transaction = await db.bankTransaction.findFirst({
        where: { id: transactionId, tenantId: tenant, isDeleted: false },
      })
      if (!transaction) return NextResponse.json({ error: 'Bank transaction not found' }, { status: 404 })
      if (transaction.isReconciled) return NextResponse.json({ error: 'Transaction is already reconciled' }, { status: 409 })

      const isDeposit = transaction.deposit > 0
      const bankAmount = isDeposit ? transaction.deposit : transaction.withdrawal
      const [sales, purchases] = await Promise.all([
        isDeposit ? db.sale.findMany({ where: { tenantId: tenant, isDeleted: false }, orderBy: { date: 'desc' }, take: 500 }) : Promise.resolve([]),
        !isDeposit ? db.purchase.findMany({ where: { tenantId: tenant, isDeleted: false }, orderBy: { date: 'desc' }, take: 500 }) : Promise.resolve([]),
      ])
      const haystack = `${transaction.description} ${transaction.reference || ''}`.toLowerCase()
      const candidates = (isDeposit ? sales : purchases).map((record: any) => {
        const paid = isDeposit
          ? Math.max(Number(record.amountReceived ?? 0), Number(record.amountPaid ?? 0))
          : Number(record.amountPaid ?? 0)
        const outstanding = Math.max(0, Number(record.totalAmount) - paid)
        if (outstanding <= 0.01 || bankAmount > outstanding + 0.01) return null
        const difference = Math.abs(outstanding - bankAmount)
        const ratio = difference / Math.max(outstanding, bankAmount, 1)
        let score = difference <= 1 ? 75 : ratio <= 0.1 ? 45 : ratio <= 0.25 ? 25 : 0
        const text = `${record.invoiceNumber || ''} ${record.partyName || ''}`.toLowerCase()
        if (record.invoiceNumber && haystack.includes(String(record.invoiceNumber).toLowerCase())) score += 25
        if (record.partyName && haystack.includes(String(record.partyName).toLowerCase())) score += 20
        if (score <= 0) return null
        return {
          type: isDeposit ? 'sale' : 'purchase',
          id: record.id,
          invoiceNumber: record.invoiceNumber,
          date: record.date,
          partyName: record.partyName,
          totalAmount: record.totalAmount,
          paymentStatus: record.paymentStatus,
          matchScore: Math.min(100, score),
        }
      }).filter(Boolean).sort((a: any, b: any) => b.matchScore - a.matchScore).slice(0, 20)
      return NextResponse.json({ matches: candidates })
    }

    if (action === 'reconcile') {
      const { transactionId, matchType, matchId } = body
      if (typeof transactionId !== 'string' || !transactionId || typeof matchId !== 'string' || !matchId || !['sale', 'purchase'].includes(matchType)) {
        return NextResponse.json({ error: 'transactionId, matchType and matchId are required' }, { status: 400 })
      }
      const result = await db.$transaction(async (tx) => {
        const transaction = await tx.bankTransaction.findFirst({
          where: { id: transactionId, tenantId: tenant, isDeleted: false },
        })
        if (!transaction) throw new BankApiError('Bank transaction not found', 404)
        if (transaction.isReconciled) throw new BankApiError('Bank transaction is already reconciled', 409)

        const linkBankTransaction = async (saleId?: string, purchaseId?: string) => {
          const linked = await tx.bankTransaction.updateMany({
            where: { id: transactionId, tenantId: tenant, isDeleted: false, isReconciled: false, version: transaction.version },
            data: { matchedSaleId: saleId ?? null, matchedPurchaseId: purchaseId ?? null, isReconciled: true, version: { increment: 1 } },
          })
          if (linked.count !== 1) throw new BankApiError('Bank transaction changed concurrently; refresh and retry', 409)
        }

        if (matchType === 'sale') {
          if (transaction.deposit <= 0 || transaction.withdrawal !== 0) throw new BankApiError('A bank deposit can only be reconciled to a sale', 400)
          const sale = await tx.sale.findFirst({ where: { id: matchId, tenantId: tenant, isDeleted: false } })
          if (!sale) throw new BankApiError('Sale not found', 404)
          // Multiple bank deposits may settle one invoice in partial instalments.
          // The Sale compare-and-swap below serializes concurrent allocations.
          // Older/imported sales may have only one of the compatibility payment fields.
          // Normalize both to the greatest recorded settlement before applying a new bank receipt.
          const received = Math.max(Number(sale.amountReceived ?? 0), Number(sale.amountPaid ?? 0))
          const paid = received
          const outstanding = Math.max(0, Number(sale.totalAmount) - received)
          if (outstanding <= 0.01 || transaction.deposit > outstanding + 0.01) {
            throw new BankApiError(`Bank deposit ₹${transaction.deposit.toFixed(2)} exceeds the outstanding sale balance ₹${outstanding.toFixed(2)}`, 400)
          }
          const nextReceived = received + transaction.deposit
          const nextPaid = paid + transaction.deposit
          const updated = await tx.sale.updateMany({
            where: { id: sale.id, tenantId: tenant, isDeleted: false, version: sale.version, amountReceived: sale.amountReceived, amountPaid: sale.amountPaid },
            data: {
              amountReceived: nextReceived,
              amountPaid: nextPaid,
              paymentStatus: Math.max(nextReceived, nextPaid) >= Number(sale.totalAmount) - 1 ? 'RECEIVED' : 'PARTIAL',
              version: { increment: 1 },
            },
          })
          if (updated.count !== 1) throw new BankApiError('Sale payment changed concurrently; refresh and retry', 409)
          await adjustPartyLedger(tx, 'debtor', sale.partyName, tenant, transaction.deposit, 'decrease', 'Customer')
          await linkBankTransaction(matchId, undefined)
          const journalEntry = await postBankReconciliationJournal(tx, tenant, access.userId, {
            ...transaction, matchedSaleId: matchId,
          }, 'sale')
          if (!journalEntry) throw new BankApiError('Bank reconciliation journal entry was not created', 409)
          await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, { reconciled: true, matchType, matchId, amount: transaction.deposit, journalEntryId: journalEntry.id })
          return { type: 'sale', invoiceNumber: sale.invoiceNumber, journalEntryId: journalEntry.id }
        }

        if (transaction.withdrawal <= 0 || transaction.deposit !== 0) throw new BankApiError('A bank withdrawal can only be reconciled to a purchase', 400)
        const purchase = await tx.purchase.findFirst({ where: { id: matchId, tenantId: tenant, isDeleted: false } })
        if (!purchase) throw new BankApiError('Purchase not found', 404)
        // Multiple bank withdrawals may settle one purchase in partial instalments.
        // The Purchase compare-and-swap below serializes concurrent allocations.
        const paid = Number(purchase.amountPaid ?? 0)
        const outstanding = Math.max(0, Number(purchase.totalAmount) - paid)
        if (outstanding <= 0.01 || transaction.withdrawal > outstanding + 0.01) {
          throw new BankApiError(`Bank withdrawal ₹${transaction.withdrawal.toFixed(2)} exceeds the outstanding purchase balance ₹${outstanding.toFixed(2)}`, 400)
        }
        const nextPaid = paid + transaction.withdrawal
        const updated = await tx.purchase.updateMany({
          where: { id: purchase.id, tenantId: tenant, isDeleted: false, version: purchase.version, amountPaid: purchase.amountPaid },
          data: { amountPaid: nextPaid, paymentStatus: nextPaid >= Number(purchase.totalAmount) - 1 ? 'PAID' : 'PARTIAL', version: { increment: 1 } },
        })
        if (updated.count !== 1) throw new BankApiError('Purchase payment changed concurrently; refresh and retry', 409)
        await adjustPartyLedger(tx, 'creditor', purchase.partyName, tenant, transaction.withdrawal, 'decrease', 'Supplier')
        await linkBankTransaction(undefined, matchId)
        const journalEntry = await postBankReconciliationJournal(tx, tenant, access.userId, {
          ...transaction, matchedPurchaseId: matchId,
        }, 'purchase')
        if (!journalEntry) throw new BankApiError('Bank reconciliation journal entry was not created', 409)
        await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, { reconciled: true, matchType, matchId, amount: transaction.withdrawal, journalEntryId: journalEntry.id })
        return { type: 'purchase', invoiceNumber: purchase.invoiceNumber, journalEntryId: journalEntry.id }
      })
      try { triggerAutoBackup(tenant, 'bank:reconcile') } catch (error: any) { console.warn('[AutoBackup] bank:reconcile failed:', error?.message) }
      return NextResponse.json({ success: true, reconciled: result })
    }

    if (action === 'unreconcile') {
      const transactionId = typeof body.transactionId === 'string' ? body.transactionId.trim() : ''
      if (!transactionId) return NextResponse.json({ error: 'transactionId is required' }, { status: 400 })
      const result = await db.$transaction(async (tx) => {
        const transaction = await tx.bankTransaction.findFirst({ where: { id: transactionId, tenantId: tenant, isDeleted: false } })
        if (!transaction) throw new BankApiError('Bank transaction not found', 404)
        if (!transaction.isReconciled) throw new BankApiError('Transaction is not reconciled', 400)

        if (transaction.matchedSaleId) {
          const sale = await tx.sale.findFirst({ where: { id: transaction.matchedSaleId, tenantId: tenant, isDeleted: false } })
          if (!sale) throw new BankApiError('Linked sale is missing or archived; reconciliation was not reversed', 409)
          // Keep legacy amountReceived/amountPaid fields aligned when reversing a settlement.
          const recordedSettlement = Math.max(Number(sale.amountReceived ?? 0), Number(sale.amountPaid ?? 0))
          const nextReceived = recordedSettlement - transaction.deposit
          const nextPaid = nextReceived
          if (nextReceived < -0.01) throw new BankApiError('Sale payment totals changed; manual review is required before unreconciling', 409)
          const updated = await tx.sale.updateMany({
            where: { id: sale.id, tenantId: tenant, isDeleted: false, version: sale.version, amountReceived: sale.amountReceived, amountPaid: sale.amountPaid },
            data: {
              amountReceived: Math.max(0, nextReceived),
              amountPaid: Math.max(0, nextPaid),
              paymentStatus: Math.max(0, nextReceived, nextPaid) <= 0.01 ? 'PENDING' : (Math.max(nextReceived, nextPaid) >= Number(sale.totalAmount) - 1 ? 'RECEIVED' : 'PARTIAL'),
              version: { increment: 1 },
            },
          })
          if (updated.count !== 1) throw new BankApiError('Sale payment changed concurrently; retry unreconciliation', 409)
          await adjustPartyLedger(tx, 'debtor', sale.partyName, tenant, transaction.deposit, 'increase', 'Customer')
        }

        if (transaction.matchedPurchaseId) {
          const purchase = await tx.purchase.findFirst({ where: { id: transaction.matchedPurchaseId, tenantId: tenant, isDeleted: false } })
          if (!purchase) throw new BankApiError('Linked purchase is missing or archived; reconciliation was not reversed', 409)
          const nextPaid = Number(purchase.amountPaid ?? 0) - transaction.withdrawal
          if (nextPaid < -0.01) throw new BankApiError('Purchase payment total changed; manual review is required before unreconciling', 409)
          const updated = await tx.purchase.updateMany({
            where: { id: purchase.id, tenantId: tenant, isDeleted: false, version: purchase.version, amountPaid: purchase.amountPaid },
            data: { amountPaid: Math.max(0, nextPaid), paymentStatus: Math.max(0, nextPaid) <= 0.01 ? 'UNPAID' : (nextPaid >= Number(purchase.totalAmount) - 1 ? 'PAID' : 'PARTIAL'), version: { increment: 1 } },
          })
          if (updated.count !== 1) throw new BankApiError('Purchase payment changed concurrently; retry unreconciliation', 409)
          await adjustPartyLedger(tx, 'creditor', purchase.partyName, tenant, transaction.withdrawal, 'increase', 'Supplier')
        }

        const journalEntry = await postBankReconciliationJournal(
          tx,
          tenant,
          access.userId,
          transaction,
          transaction.matchedSaleId ? 'sale' : 'purchase',
          true,
        )
        const unlinked = await tx.bankTransaction.updateMany({
          where: {
            id: transactionId, tenantId: tenant, isDeleted: false, isReconciled: true,
            version: transaction.version,
            matchedSaleId: transaction.matchedSaleId,
            matchedPurchaseId: transaction.matchedPurchaseId,
          },
          data: { matchedSaleId: null, matchedPurchaseId: null, isReconciled: false, version: { increment: 1 } },
        })
        if (unlinked.count !== 1) throw new BankApiError('Bank transaction changed concurrently; refresh and retry', 409)
        await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, {
          reconciled: false, unreconciled: true, reversalJournalEntryId: journalEntry?.id ?? null,
        })
        return { id: transactionId, isReconciled: false, reversalJournalEntryId: journalEntry?.id ?? null }
      })
      try { triggerAutoBackup(tenant, 'bank:unreconcile') } catch (error: any) { console.warn('[AutoBackup] bank:unreconcile failed:', error?.message) }
      return NextResponse.json({ success: true, transaction: result })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    if (error instanceof BankApiError) return NextResponse.json({ error: error.message }, { status: error.statusCode })
    console.error('[Bank API] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
