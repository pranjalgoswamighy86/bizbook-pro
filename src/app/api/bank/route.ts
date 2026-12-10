import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant } from '@/lib/api-helpers'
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

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action, tenantId } = body

    // Every bank action is authenticated and resolved against the user's tenant.
    const access = await requireAuthAndTenant(req, tenantId)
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
        if (outstanding <= 0.01) return null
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
          const existingMatch = await tx.bankTransaction.findFirst({
            where: { matchedSaleId: matchId, id: { not: transactionId }, tenantId: tenant, isDeleted: false },
          })
          if (existingMatch) throw new BankApiError('Sale is already linked to another bank transaction', 409)
          const received = Number(sale.amountReceived ?? 0)
          const paid = Number(sale.amountPaid ?? 0)
          const outstanding = Math.max(0, Number(sale.totalAmount) - Math.max(received, paid))
          if (outstanding <= 0.01 || Math.abs(transaction.deposit - outstanding) > 1) {
            throw new BankApiError(`Bank deposit ₹${transaction.deposit.toFixed(2)} does not match the outstanding sale balance ₹${outstanding.toFixed(2)}`, 400)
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
          const debtor = await tx.debtor.findFirst({ where: { name: sale.partyName, tenantId: tenant, isDeleted: false } })
          if (debtor) {
            const balance = await tx.debtor.updateMany({
              where: { id: debtor.id, tenantId: tenant, isDeleted: false, version: debtor.version, currentBalance: debtor.currentBalance },
              data: { currentBalance: Math.max(0, debtor.currentBalance - transaction.deposit), version: { increment: 1 } },
            })
            if (balance.count !== 1) throw new BankApiError('Customer balance changed concurrently; retry reconciliation', 409)
          }
          await linkBankTransaction(matchId, undefined)
          await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, { reconciled: true, matchType, matchId, amount: transaction.deposit })
          return { type: 'sale', invoiceNumber: sale.invoiceNumber }
        }

        if (transaction.withdrawal <= 0 || transaction.deposit !== 0) throw new BankApiError('A bank withdrawal can only be reconciled to a purchase', 400)
        const purchase = await tx.purchase.findFirst({ where: { id: matchId, tenantId: tenant, isDeleted: false } })
        if (!purchase) throw new BankApiError('Purchase not found', 404)
        const existingMatch = await tx.bankTransaction.findFirst({
          where: { matchedPurchaseId: matchId, id: { not: transactionId }, tenantId: tenant, isDeleted: false },
        })
        if (existingMatch) throw new BankApiError('Purchase is already linked to another bank transaction', 409)
        const paid = Number(purchase.amountPaid ?? 0)
        const outstanding = Math.max(0, Number(purchase.totalAmount) - paid)
        if (outstanding <= 0.01 || Math.abs(transaction.withdrawal - outstanding) > 1) {
          throw new BankApiError(`Bank withdrawal ₹${transaction.withdrawal.toFixed(2)} does not match the outstanding purchase balance ₹${outstanding.toFixed(2)}`, 400)
        }
        const nextPaid = paid + transaction.withdrawal
        const updated = await tx.purchase.updateMany({
          where: { id: purchase.id, tenantId: tenant, isDeleted: false, version: purchase.version, amountPaid: purchase.amountPaid },
          data: { amountPaid: nextPaid, paymentStatus: nextPaid >= Number(purchase.totalAmount) - 1 ? 'PAID' : 'PARTIAL', version: { increment: 1 } },
        })
        if (updated.count !== 1) throw new BankApiError('Purchase payment changed concurrently; refresh and retry', 409)
        const creditor = await tx.creditor.findFirst({ where: { name: purchase.partyName, tenantId: tenant, isDeleted: false } })
        if (creditor) {
          const balance = await tx.creditor.updateMany({
            where: { id: creditor.id, tenantId: tenant, isDeleted: false, version: creditor.version, currentBalance: creditor.currentBalance },
            data: { currentBalance: Math.max(0, creditor.currentBalance - transaction.withdrawal), version: { increment: 1 } },
          })
          if (balance.count !== 1) throw new BankApiError('Supplier balance changed concurrently; retry reconciliation', 409)
        }
        await linkBankTransaction(undefined, matchId)
        await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, { reconciled: true, matchType, matchId, amount: transaction.withdrawal })
        return { type: 'purchase', invoiceNumber: purchase.invoiceNumber }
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
          const received = Number(sale.amountReceived ?? 0)
          const paid = Number(sale.amountPaid ?? 0)
          const nextReceived = received - transaction.deposit
          const nextPaid = paid - transaction.deposit
          if (nextReceived < -0.01 || nextPaid < -0.01) throw new BankApiError('Sale payment totals changed; manual review is required before unreconciling', 409)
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
          const debtor = await tx.debtor.findFirst({ where: { name: sale.partyName, tenantId: tenant, isDeleted: false } })
          if (debtor) {
            const balance = await tx.debtor.updateMany({
              where: { id: debtor.id, tenantId: tenant, isDeleted: false, version: debtor.version, currentBalance: debtor.currentBalance },
              data: { currentBalance: debtor.currentBalance + transaction.deposit, version: { increment: 1 } },
            })
            if (balance.count !== 1) throw new BankApiError('Customer balance changed concurrently; retry unreconciliation', 409)
          }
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
          const creditor = await tx.creditor.findFirst({ where: { name: purchase.partyName, tenantId: tenant, isDeleted: false } })
          if (creditor) {
            const balance = await tx.creditor.updateMany({
              where: { id: creditor.id, tenantId: tenant, isDeleted: false, version: creditor.version, currentBalance: creditor.currentBalance },
              data: { currentBalance: creditor.currentBalance + transaction.withdrawal, version: { increment: 1 } },
            })
            if (balance.count !== 1) throw new BankApiError('Supplier balance changed concurrently; retry unreconciliation', 409)
          }
        }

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
        await writeBankAudit(tx, access, 'UPDATE', transactionId, transaction.description, { reconciled: false, unreconciled: true })
        return { id: transactionId, isReconciled: false }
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
