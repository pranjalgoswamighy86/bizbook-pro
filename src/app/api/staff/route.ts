import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'
// v4.159: triggerAutoBackup after salary payment
import { triggerAutoBackup } from '@/lib/auto-backup'
import { roundTo2 } from '@/lib/gst-utils'
import { parsePayrollDate } from '@/lib/payroll-validation'
import { createBalancedJournalEntry } from '@/lib/je-balance'

function getSalaryConflictResponse(error: unknown): NextResponse | null {
  if (error instanceof Error && error.message === 'SALARY_MONTH_ALREADY_RECORDED') {
    return NextResponse.json({ error: 'A salary record already exists for this staff member and month. Open the existing record to review or disburse it.', code: 'SALARY_MONTH_ALREADY_RECORDED' }, { status: 409 })
  }
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
  if (code === 'P2034') {
    return NextResponse.json({ error: 'Another salary operation for this staff member was saved concurrently. Refresh and check salary history before retrying.', code: 'SALARY_CONCURRENCY_CONFLICT' }, { status: 409 })
  }
  return null
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body

    if (action === 'create') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const canManagePayroll = ['JUNIOR_ADMIN', 'MAIN_ADMIN'].includes(access.role)
      const rawData = body.data
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'A valid staff object is required' }, { status: 400 })
      }
      const data: Record<string, unknown> = {}
      const restrictedFields = ['salary', 'address', 'aadhaar', 'pan']
      if (!canManagePayroll && restrictedFields.some((field) => rawData[field] !== undefined)) {
        return NextResponse.json({ error: 'Payroll and identity details require payroll-management access.' }, { status: 403 })
      }
      for (const field of ['name', 'phone', 'email', 'role', 'department', 'joinDate', ...(canManagePayroll ? ['salary', 'address', 'aadhaar', 'pan'] : [])]) {
        if (rawData[field] !== undefined) data[field] = rawData[field]
      }
      const name = String(data.name || '').trim()
      if (!name) return NextResponse.json({ error: 'Staff name is required' }, { status: 400 })
      if (data.salary !== undefined) {
        const salary = Number(data.salary)
        if (!Number.isFinite(salary) || salary < 0) return NextResponse.json({ error: 'Salary must be a valid non-negative number' }, { status: 400 })
        data.salary = salary
      }
      if (data.joinDate) {
        const joinDate = new Date(String(data.joinDate))
        if (Number.isNaN(joinDate.getTime())) return NextResponse.json({ error: 'Invalid joining date' }, { status: 400 })
        data.joinDate = joinDate
      } else if (data.joinDate === null || data.joinDate === '') {
        data.joinDate = null
      }
      data.name = name
      const staff = await db.staff.create({
        data: { ...data, tenantId: access.tenantId } as any,
        select: { id: true, name: true, phone: true, email: true, role: true, department: true, joinDate: true, isActive: true },
      })
      return NextResponse.json({ staff })
    }

    if (action === 'update') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const canManagePayroll = ['JUNIOR_ADMIN', 'MAIN_ADMIN'].includes(access.role)
      const { id, data: rawData } = body
      if (typeof id !== 'string' || !id.trim() || !rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return NextResponse.json({ error: 'A valid staff ID and update object are required' }, { status: 400 })
      }
      const data: Record<string, unknown> = {}
      const restrictedFields = ['salary', 'address', 'aadhaar', 'pan']
      if (!canManagePayroll && restrictedFields.some((field) => rawData[field] !== undefined)) {
        return NextResponse.json({ error: 'Payroll and identity details require payroll-management access.' }, { status: 403 })
      }
      for (const field of ['name', 'phone', 'email', 'role', 'department', 'joinDate', ...(canManagePayroll ? ['salary', 'address', 'aadhaar', 'pan'] : [])]) {
        if (rawData[field] !== undefined) data[field] = rawData[field]
      }
      if (Object.keys(data).length === 0) {
        return NextResponse.json({ error: 'No editable staff fields were supplied' }, { status: 400 })
      }
      if (data.name !== undefined) {
        data.name = String(data.name).trim()
        if (!data.name) return NextResponse.json({ error: 'Staff name cannot be empty' }, { status: 400 })
      }
      if (data.salary !== undefined) {
        const salary = Number(data.salary)
        if (!Number.isFinite(salary) || salary < 0) return NextResponse.json({ error: 'Salary must be a valid non-negative number' }, { status: 400 })
        data.salary = salary
      }
      if (data.joinDate) {
        const joinDate = new Date(String(data.joinDate))
        if (Number.isNaN(joinDate.getTime())) return NextResponse.json({ error: 'Invalid joining date' }, { status: 400 })
        data.joinDate = joinDate
      } else if (data.joinDate === null || data.joinDate === '') {
        data.joinDate = null
      }
      const updateResult = await db.staff.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: data as any,
      })
      if (updateResult.count !== 1) {
        return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
      }
      const staff = await db.staff.findFirst({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        select: { id: true, name: true, phone: true, email: true, role: true, department: true, joinDate: true, isActive: true },
      })
      return NextResponse.json({ staff })
    }

    if (action === 'delete') {
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id } = body
      if (typeof id !== 'string' || !id.trim()) {
        return NextResponse.json({ error: 'A valid staff ID is required' }, { status: 400 })
      }
      const deleted = await db.staff.updateMany({
        where: { id, tenantId: access.tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: new Date() },
      })
      if (deleted.count !== 1) {
        return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
      }
      return NextResponse.json({ success: true })
    }

    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { search, department, activeOnly } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId, isDeleted: false }
      if (search) {
        where.OR = [
          { name: { contains: search } },
          { phone: { contains: search } },
          { department: { contains: search } },
        ]
      }
      if (department) where.department = department
      if (activeOnly) where.isActive = true

      const canViewPayroll = ['JUNIOR_ADMIN', 'MAIN_ADMIN'].includes(access.role)
      const staffList = await db.staff.findMany({
        where,
        // The directory does not need identity documents or payroll internals.
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          role: true,
          department: true,
          ...(canViewPayroll ? { salary: true } : {}),
          joinDate: true,
          isActive: true,
          ...(canViewPayroll ? { salaryPayments: {
            where: { isDeleted: false },
            select: {
              id: true,
              month: true,
              amount: true,
              paidDate: true,
              paymentMode: true,
              status: true,
            },
            orderBy: { paidDate: 'desc' },
            take: 3,
          } } : {}),
        },
        orderBy: { name: 'asc' },
      })
      return NextResponse.json({ staff: staffList })
    }

    // ============================================================
    // v4.159: PAY-SALARY — completely rewritten with:
    //   1. Auth check (was missing — security hole)
    //   2. db.$transaction wrapper (atomic)
    //   3. Journal entry: Dr Salary Expense / Cr Cash (if paid) or Cr Creditors (if due)
    //   4. Creditor creation if salary is DUE (unpaid)
    //   5. Audit log
    //   6. triggerAutoBackup
    // ============================================================
    if (action === 'pay-salary') {
      // v6.28.0: BACKWARD-COMPATIBLE direct payment path.
      // Still supported for callers that want a single combined entry
      // (Dr Salary Expense / Cr Cash). For the proper two-step
      // accrual → disbursement flow, use 'accrue-salary' then 'mark-salary-paid'.
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { staffId, month, amount, paidDate, paymentMode, notes, isDue } = body
      if (typeof staffId !== 'string' || !staffId.trim() || typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return NextResponse.json({ error: 'A valid staff member and payroll month (YYYY-MM) are required.' }, { status: 400 })
      }

      const numAmount = roundTo2(Number(amount))
      if (!Number.isFinite(numAmount) || numAmount <= 0) {
        return NextResponse.json({ error: 'Amount must be greater than 0' }, { status: 400 })
      }
      const payrollDate = parsePayrollDate(paidDate)
      if (!payrollDate) {
        return NextResponse.json({ error: 'paidDate must be a valid ISO date or ISO date-time.' }, { status: 400 })
      }

      const staff = await db.staff.findFirst({
        where: { id: staffId, tenantId: access.tenantId, isDeleted: false },
      })
      if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })

      // Use transaction for atomicity — salary payment + journal entry + creditor must all succeed or all fail
      let payment
      try {
        payment = await db.$transaction(async (tx) => {
        const existingPayment = await tx.salaryPayment.findFirst({
          where: { staffId, tenantId: access.tenantId, month, isDeleted: false },
          select: { id: true },
        })
        if (existingPayment) throw new Error('SALARY_MONTH_ALREADY_RECORDED')

        // 1. Create salary payment record (status PAID for direct payment, DUE for isDue)
        const isUnpaid = isDue || paymentMode === 'UNPAID' || paymentMode === 'DUE'
        const salaryPayment = await tx.salaryPayment.create({
          data: {
            staffId,
            month,
            amount: numAmount,
            paidDate: payrollDate,
            paymentMode: paymentMode || (isDue ? 'UNPAID' : 'CASH'),
            notes: notes || null,
            tenantId: access.tenantId,
            status: isUnpaid ? 'DUE' : 'PAID',
          },
        })

        // 2. Journal entry: Dr Salary Expense (50400) / Cr Cash (10100) or Cr Creditors (20100)
        const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
        const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
        let salaryAccount = findAccount('50400')
        let cashAccount = findAccount('10100')
        let creditorsAccount = findAccount('20100')

        if (!salaryAccount) salaryAccount = await tx.account.create({ data: { accountCode: '50400', name: 'Salary Expense', type: 'Expense', tenantId: access.tenantId } })
        if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId: access.tenantId } })
        if (!creditorsAccount) creditorsAccount = await tx.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId: access.tenantId } })

        const jeLines = [
          {
            accountId: salaryAccount!.id,
            debit: numAmount,
            credit: 0,
            description: `Salary for ${staff.name} - ${month}`,
          },
          {
            accountId: isUnpaid ? creditorsAccount!.id : cashAccount!.id,
            debit: 0,
            credit: numAmount,
            description: isUnpaid
              ? `Salary due to ${staff.name} for ${month}`
              : `Cash paid to ${staff.name} for ${month}`,
          },
        ]

        const je = await createBalancedJournalEntry(tx, {
          data: {
            entryDate: payrollDate,
            reference: `SAL/${month}/${staff.name.slice(0, 10)}`,
            description: `Salary payment - ${staff.name} - ${month}`,
            sourceType: 'SALARY',
            sourceId: salaryPayment.id,
            isPosted: true,
            tenantId: access.tenantId,
            createdBy: access.userId,
            lines: { create: jeLines },
          },
        })

        // Link the JE to the salary payment for audit trail
        await tx.salaryPayment.update({
          where: { id: salaryPayment.id },
          data: isUnpaid
            ? { accrualJEId: je.id, status: 'DUE' }
            : { accrualJEId: je.id, status: 'PAID' },
        })

        // 3. If salary is DUE (unpaid), create/update Creditor entry and link it
        if (isUnpaid) {
          const existingCreditor = await tx.creditor.findFirst({
            where: { name: staff.name, tenantId: access.tenantId, isDeleted: false },
          })
          let creditorId: string
          if (existingCreditor) {
            const updated = await tx.creditor.updateMany({
              where: { id: existingCreditor.id, tenantId: access.tenantId, isDeleted: false },
              data: { currentBalance: { increment: numAmount } },
            })
            if (updated.count !== 1) throw new Error('Salary creditor changed during payment; retry the transaction')
            creditorId = existingCreditor.id
          } else {
            const created = await tx.creditor.create({
              data: {
                name: staff.name,
                phone: staff.phone || null,
                currentBalance: numAmount,
                tenantId: access.tenantId,
              },
            })
            creditorId = created.id
          }
          // Link creditor to salary payment for precise disbursement later
          await tx.salaryPayment.update({
            where: { id: salaryPayment.id },
            data: { creditorId },
          })
        }

        // 4. Audit log
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'CREATE',
            entityType: 'SalaryPayment',
            entityId: salaryPayment.id,
            entityName: `Salary - ${staff.name} - ${month}`,
            changes: JSON.stringify({ amount: numAmount, month, paymentMode, isDue: !!isDue, status: isUnpaid ? 'DUE' : 'PAID' }),
          },
        })

        return salaryPayment
        }, { isolationLevel: 'Serializable' })
      } catch (error) {
        const conflict = getSalaryConflictResponse(error)
        if (conflict) return conflict
        throw error
      }

      // 5. Auto-backup (fire-and-forget, outside transaction)
      triggerAutoBackup(tenantId, 'salary:pay')

      return NextResponse.json({ payment, success: true })
    }

    // ============================================================
    // v6.28.0: ACCRUE-SALARY — Step 1 of the two-step flow.
    // Accrues salary as a Payable (Creditor) without disbursing cash.
    // Posts: Dr Salary Expense (50400) / Cr Accounts Payable (20100)
    // Creates/updates a Creditor record linked to the staff member.
    // Sets SalaryPayment.status = 'DUE'.
    // ============================================================
    if (action === 'accrue-salary') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { staffId, month, amount, accrualDate, notes } = body
      if (typeof staffId !== 'string' || !staffId.trim() || typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return NextResponse.json({ error: 'A valid staff member and payroll month (YYYY-MM) are required.' }, { status: 400 })
      }

      const numAmount = roundTo2(Number(amount))
      if (!Number.isFinite(numAmount) || numAmount <= 0) {
        return NextResponse.json({ error: 'Amount must be greater than 0' }, { status: 400 })
      }
      const payrollDate = parsePayrollDate(accrualDate)
      if (!payrollDate) {
        return NextResponse.json({ error: 'accrualDate must be a valid ISO date or ISO date-time.' }, { status: 400 })
      }

      const staff = await db.staff.findFirst({
        where: { id: staffId, tenantId: access.tenantId, isDeleted: false },
      })
      if (!staff) return NextResponse.json({ error: 'Staff not found' }, { status: 404 })

      let payment
      try {
        payment = await db.$transaction(async (tx) => {
        const existingPayment = await tx.salaryPayment.findFirst({
          where: { staffId, tenantId: access.tenantId, month, isDeleted: false },
          select: { id: true },
        })
        if (existingPayment) throw new Error('SALARY_MONTH_ALREADY_RECORDED')

        // 1. Create salary payment record with status DUE
        const salaryPayment = await tx.salaryPayment.create({
          data: {
            staffId,
            month,
            amount: numAmount,
            paidDate: payrollDate,
            paymentMode: 'UNPAID',
            notes: notes || null,
            tenantId: access.tenantId,
            status: 'DUE',
          },
        })

        // 2. Ensure accounts exist
        const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
        const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
        let salaryAccount = findAccount('50400')
        let apAccount = findAccount('20100')
        if (!salaryAccount) salaryAccount = await tx.account.create({ data: { accountCode: '50400', name: 'Salary Expense', type: 'Expense', tenantId: access.tenantId } })
        if (!apAccount) apAccount = await tx.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId: access.tenantId } })

        // 3. Post accrual JE: Dr Salary Expense / Cr Accounts Payable
        const je = await createBalancedJournalEntry(tx, {
          data: {
            entryDate: payrollDate,
            reference: `SAL-ACCRUE/${month}/${staff.name.slice(0, 10)}`,
            description: `Salary accrual - ${staff.name} - ${month}`,
            sourceType: 'SALARY',
            sourceId: salaryPayment.id,
            isPosted: true,
            tenantId: access.tenantId,
            createdBy: access.userId,
            lines: {
              create: [
                { accountId: salaryAccount!.id, debit: numAmount, credit: 0, description: `Accrued salary - ${staff.name} - ${month}` },
                { accountId: apAccount!.id, debit: 0, credit: numAmount, description: `Payable to ${staff.name} - ${month}` },
              ],
            },
          },
        })

        // 4. Create/update Creditor and link to salary payment
        const existingCreditor = await tx.creditor.findFirst({
          where: { name: staff.name, tenantId: access.tenantId, isDeleted: false },
        })
        let creditorId: string
        if (existingCreditor) {
          const updated = await tx.creditor.updateMany({
            where: { id: existingCreditor.id, tenantId: access.tenantId, isDeleted: false },
            data: { currentBalance: { increment: numAmount } },
          })
          if (updated.count !== 1) throw new Error('Salary creditor changed during accrual; retry the transaction')
          creditorId = existingCreditor.id
        } else {
          const created = await tx.creditor.create({
            data: {
              name: staff.name,
              phone: staff.phone || null,
              currentBalance: numAmount,
              tenantId: access.tenantId,
            },
          })
          creditorId = created.id
        }

        // 5. Link JE + creditor to the salary payment
        await tx.salaryPayment.update({
          where: { id: salaryPayment.id },
          data: { accrualJEId: je.id, creditorId },
        })

        // 6. Audit log
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'CREATE',
            entityType: 'SalaryPayment',
            entityId: salaryPayment.id,
            entityName: `Salary accrual - ${staff.name} - ${month}`,
            changes: JSON.stringify({ amount: numAmount, month, status: 'DUE', step: 'accrue' }),
          },
        })

        return salaryPayment
        }, { isolationLevel: 'Serializable' })
      } catch (error) {
        const conflict = getSalaryConflictResponse(error)
        if (conflict) return conflict
        throw error
      }

      triggerAutoBackup(tenantId, 'salary:accrue')
      return NextResponse.json({ payment, success: true })
    }

    // ============================================================
    // v6.28.0: MARK-SALARY-PAID — Step 2 of the two-step flow.
    // Disburses a previously-accrued salary. Posts the clearing entry:
    //   Dr Accounts Payable (20100) / Cr Cash (10100) or Bank (10200)
    // Decrements the linked Creditor.currentBalance.
    // Sets SalaryPayment.status = 'PAID' and links disbursementJEId.
    // ============================================================
    if (action === 'mark-salary-paid') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { salaryPaymentId, paymentMode, paidDate, notes } = body
      if (!salaryPaymentId) {
        return NextResponse.json({ error: 'salaryPaymentId is required' }, { status: 400 })
      }

      const salaryPayment = await db.salaryPayment.findFirst({
        where: { id: salaryPaymentId, tenantId: access.tenantId, isDeleted: false },
        include: { staff: true },
      })
      if (!salaryPayment) {
        return NextResponse.json({ error: 'Salary payment not found' }, { status: 404 })
      }
      if (salaryPayment.status !== 'DUE') {
        return NextResponse.json({
          error: salaryPayment.status === 'PAID'
            ? 'Salary already marked as paid'
            : 'Only accrued salary payments can be disbursed. Reconcile this salary record before retrying.',
          code: 'SALARY_NOT_DUE',
        }, { status: 409 })
      }

      const numAmount = roundTo2(Number(salaryPayment.amount))
      if (!Number.isFinite(numAmount) || numAmount <= 0) throw new Error('Stored salary amount is invalid; reconcile the payment before disbursement')
      const mode = paymentMode || 'CASH'
      const disburseDate = parsePayrollDate(paidDate)
      if (!disburseDate) {
        return NextResponse.json({ error: 'paidDate must be a valid ISO date or ISO date-time.' }, { status: 400 })
      }

      await db.$transaction(async (tx) => {
        // 1. Ensure accounts exist
        const accounts = await tx.account.findMany({ where: { tenantId: access.tenantId } })
        const findAccount = (code: string) => accounts.find(a => a.accountCode === code)
        let apAccount = findAccount('20100')
        let cashAccount = findAccount('10100')
        let bankAccount = findAccount('10200')
        if (!apAccount) apAccount = await tx.account.create({ data: { accountCode: '20100', name: 'Accounts Payable', type: 'Liability', tenantId: access.tenantId } })
        if (!cashAccount) cashAccount = await tx.account.create({ data: { accountCode: '10100', name: 'Cash', type: 'Asset', tenantId: access.tenantId } })
        if (!bankAccount) bankAccount = await tx.account.create({ data: { accountCode: '10200', name: 'Bank Account', type: 'Asset', tenantId: access.tenantId } })

        // v6.27.5: pick the right cash-equivalent account based on paymentMode
        const creditAccount = (mode === 'BANK' || mode === 'CHEQUE' || mode === 'NEFT' || mode === 'RTGS' || mode === 'UPI')
          ? bankAccount! : cashAccount!

        // 2. Post disbursement JE: Dr Accounts Payable / Cr Cash|Bank
        const je = await createBalancedJournalEntry(tx, {
          data: {
            entryDate: disburseDate,
            reference: `SAL-PAY/${salaryPayment.month}/${salaryPayment.staff.name.slice(0, 10)}`,
            description: `Salary disbursement - ${salaryPayment.staff.name} - ${salaryPayment.month}`,
            sourceType: 'SALARY_PAYMENT',
            sourceId: salaryPayment.id,
            isPosted: true,
            tenantId: access.tenantId,
            createdBy: access.userId,
            lines: {
              create: [
                { accountId: apAccount!.id, debit: numAmount, credit: 0, description: `Cleared payable to ${salaryPayment.staff.name}` },
                { accountId: creditAccount.id, debit: 0, credit: numAmount, description: `Paid to ${salaryPayment.staff.name} via ${mode}` },
              ],
            },
          },
        })

        // 3. Decrement the linked Creditor balance
        if (!salaryPayment.creditorId) {
          throw new Error('Salary creditor link is missing; reconcile the payable before disbursement')
        }
        const creditor = await tx.creditor.findFirst({
          where: { id: salaryPayment.creditorId, tenantId: access.tenantId, isDeleted: false },
        })
        if (!creditor) throw new Error('Linked salary creditor was not found; reconcile the payable before disbursement')
        const balanceUpdate = await tx.creditor.updateMany({
          where: {
            id: creditor.id,
            tenantId: access.tenantId,
            isDeleted: false,
            currentBalance: { equals: creditor.currentBalance, gte: numAmount },
          },
          data: { currentBalance: { decrement: numAmount } },
        })
        if (balanceUpdate.count !== 1) {
          throw new Error('Salary creditor balance is insufficient or changed concurrently; reconcile and retry the disbursement')
        }

        // 4. Update salary payment: status PAID + link disbursement JE
        const paymentUpdate = await tx.salaryPayment.updateMany({
          where: { id: salaryPayment.id, tenantId: access.tenantId, isDeleted: false, status: salaryPayment.status },
          data: {
            status: 'PAID',
            paymentMode: mode,
            paidDate: disburseDate,
            disbursementJEId: je.id,
            notes: notes || salaryPayment.notes,
          },
        })
        if (paymentUpdate.count !== 1) throw new Error('Salary payment was already changed; refresh and retry')

        // 5. Audit log
        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'UPDATE',
            entityType: 'SalaryPayment',
            entityId: salaryPayment.id,
            entityName: `Salary disbursement - ${salaryPayment.staff.name} - ${salaryPayment.month}`,
            changes: JSON.stringify({ amount: numAmount, month: salaryPayment.month, paymentMode: mode, status: 'PAID', step: 'disburse' }),
          },
        })
      })

      triggerAutoBackup(tenantId, 'salary:disburse')
      return NextResponse.json({ success: true })
    }

    if (action === 'salary-history') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { staffId } = body
      if (typeof staffId !== 'string' || !staffId.trim()) {
        return NextResponse.json({ error: 'A valid staff member is required' }, { status: 400 })
      }
      // v6.30.3: SECURITY FIX — was: findMany({ where: { staffId } }) with no
      // tenantId filter. A caller could read another tenant's staff salary
      // history by passing their staffId. Now scopes by tenantId + verifies
      // the staff belongs to this tenant first.
      const staffExists = await db.staff.findFirst({
        where: { id: staffId, tenantId: access.tenantId, isDeleted: false },
        select: { id: true },
      })
      if (!staffExists) {
        return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
      }
      const payments = await db.salaryPayment.findMany({
        where: { staffId, tenantId: access.tenantId, isDeleted: false },
        orderBy: { paidDate: 'desc' },
      })
      return NextResponse.json({ payments })
    }

    // ============================================================
    // v6.5: SET USAGE LIMIT — Main admin sets monthly hour limit for a user
    // ============================================================
    if (action === 'set-usage-limit') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { targetUserId, maxSecondsPerMonth } = body
      if (!targetUserId) {
        return NextResponse.json({ error: 'targetUserId is required' }, { status: 400 })
      }

      // Validate that target user is in this tenant
      const targetUserTenant = await db.userTenant.findUnique({
        where: { userId_tenantId: { userId: targetUserId, tenantId: access.tenantId } },
      })
      if (!targetUserTenant) {
        return NextResponse.json({ error: 'User not found in this company' }, { status: 404 })
      }

      // MAIN_ADMIN can set limits for all non-view users
      // JUNIOR_ADMIN can only set limits for DATA_ENTRY users (but this route requires MAIN_ADMIN)
      await db.userTenant.update({
        where: { userId_tenantId: { userId: targetUserId, tenantId: access.tenantId } },
        data: {
          maxSecondsPerMonth: maxSecondsPerMonth || null, // null = unlimited
          limitSetBy: access.userId,
          limitSetAt: new Date(),
        },
      })

      await writeAuditLog({
        tenantId: access.tenantId,
        userId: access.userId,
        userName: access.user.name,
        action: 'UPDATE',
        entityType: 'UserLimit',
        entityId: targetUserId,
        entityName: `Set limit to ${maxSecondsPerMonth ? Math.floor(maxSecondsPerMonth / 3600) + 'h' : 'unlimited'}`,
      })

      return NextResponse.json({ success: true, message: 'Usage limit updated' })
    }

    // ============================================================
    // v6.5: GET USAGE LIMITS — Get all users with their limits
    // ============================================================
    if (action === 'get-usage-limits') {
      const access = await requireAuthAndRole(req, tenantId, ['MAIN_ADMIN', 'JUNIOR_ADMIN'])
      if (access instanceof NextResponse) return access

      // JUNIOR_ADMIN can only see DATA_ENTRY users' limits
      // MAIN_ADMIN can see all users' limits
      const roleFilter = access.role === 'JUNIOR_ADMIN'
        ? { role: 'DATA_ENTRY' as const }
        : {}

      const userTenants = await db.userTenant.findMany({
        where: { tenantId: access.tenantId, ...roleFilter },
        include: { user: true },
      })

      // Get monthly usage for each user
      const monthStart = new Date()
      monthStart.setDate(1)
      monthStart.setHours(0, 0, 0, 0)

      const usersWithUsage = await Promise.all(
        userTenants.map(async (ut) => {
          const usage = await db.usageLog.aggregate({
            where: {
              userId: ut.userId,
              subscription: { is: { tenantId: access.tenantId } },
              loggedAt: { gte: monthStart },
            },
            _sum: { secondsUsed: true },
          })
          return {
            userId: ut.userId,
            userName: ut.user.name,
            email: ut.user.email,
            role: ut.role,
            maxSecondsPerMonth: ut.maxSecondsPerMonth,
            limitSetBy: ut.limitSetBy,
            limitSetAt: ut.limitSetAt,
            usedThisMonth: usage._sum.secondsUsed || 0,
          }
        })
      )

      return NextResponse.json({ users: usersWithUsage })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Staff error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
