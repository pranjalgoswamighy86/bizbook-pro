import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { triggerAutoBackup } from '@/lib/auto-backup'
import { requireAuthAndTenant, requireAuthAndRole, requireAuth, writeAuditLog } from '@/lib/api-helpers'

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const auth = await requireAuth(req)
    if (auth instanceof NextResponse) return auth

    const body = await req.json()
    const { action, tenantId } = body

    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID is required' }, { status: 400 })
    }

    // Check-in: record a staff member's check-in time
    if (action === 'check-in') {
      // v6.30.3: SECURITY FIX — was missing auth entirely. A caller could
      // create attendance records for ANY tenant's staff by passing their
      // staffId + the caller's own tenantId, polluting another tenant's
      // attendance data. Now requires auth + scopes the staff lookup by
      // tenantId so you can only check in your own tenant's staff.
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { staffId, date, checkInTime, method } = body
      const checkIn = new Date(checkInTime || new Date())
      const attendanceDate = new Date(date || new Date())

      // v4.149: Lookup staff name for denormalized field
      // v6.30.3: scope by tenantId — blocks cross-tenant check-in
      const staff = await db.staff.findFirst({
        where: { id: staffId, tenantId: access.tenantId, isDeleted: false },
        select: { name: true },
      })
      if (!staff) {
        return NextResponse.json({ error: 'Staff not found' }, { status: 404 })
      }

      // Check if attendance record already exists for this staff+date
      const existing = await db.staffAttendance.findFirst({
        where: { staffId, tenantId: access.tenantId, date: attendanceDate, isDeleted: false },
      })

      if (existing) {
        // Update check-in time if not already set
        if (!existing.checkIn) {
          const updated = await db.staffAttendance.update({
            where: { id: existing.id, tenantId: access.tenantId, isDeleted: false },
            data: { checkIn, checkInMethod: method || 'MANUAL', status: 'PRESENT' },
          })
          triggerAutoBackup(tenantId, 'attendance:check-in')
          return NextResponse.json({ attendance: updated })
        }
        return NextResponse.json({ attendance: existing, message: 'Already checked in' })
      }

      const attendance = await db.staffAttendance.create({
        data: {
          staffId,
          staffName: staff.name,
          date: attendanceDate,
          checkIn,
          checkInMethod: method || 'MANUAL',
          status: 'PRESENT',
          tenantId: access.tenantId,
        },
      })
      triggerAutoBackup(tenantId, 'attendance:check-in')
      return NextResponse.json({ attendance })
    }

    // Check-out: record a staff member's check-out time
    if (action === 'check-out') {
      // v6.30.3: SECURITY FIX — was missing auth entirely. Now requires auth
      // and scopes the check-in lookup by tenantId so you can't check out
      // another tenant's staff.
      const access = await requireAuthAndRole(req, tenantId, ['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { staffId, date, checkOutTime, method } = body
      const checkOut = new Date(checkOutTime || new Date())
      const attendanceDate = new Date(date || new Date())

      const existing = await db.staffAttendance.findFirst({
        where: { staffId, tenantId: access.tenantId, date: attendanceDate, isDeleted: false },
      })

      if (!existing) {
        return NextResponse.json({ error: 'No check-in record found' }, { status: 404 })
      }

      // Calculate working hours
      let workingHours = existing.workingHours || 0
      if (existing.checkIn) {
        const diffMs = checkOut.getTime() - new Date(existing.checkIn).getTime()
        workingHours = Math.round((diffMs / (1000 * 60 * 60)) * 100) / 100
      }

      const updated = await db.staffAttendance.update({
        where: { id: existing.id, tenantId: access.tenantId, isDeleted: false },
        data: {
          checkOut,
          checkOutMethod: method || 'MANUAL',
          workingHours: Math.max(0, workingHours),
        },
      })
      triggerAutoBackup(tenantId, 'attendance:check-out')
      return NextResponse.json({ attendance: updated })
    }

    // List attendance records for a date
    if (action === 'list') {
      // ---- SECURITY PATCH v1: auth + tenant access ----
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access
      // --------------------------------------------------

      const { date, staffId, month } = body
      const where: Record<string, unknown> = { tenantId: access.tenantId, isDeleted: false }

      if (date) {
        const start = new Date(date)
        start.setHours(0, 0, 0, 0)
        const end = new Date(date)
        end.setHours(23, 59, 59, 999)
        where.date = { gte: start, lte: end }
      } else if (month) {
        // month format: "2025-03"
        const [year, mon] = month.split('-').map(Number)
        const start = new Date(year, mon - 1, 1)
        const end = new Date(year, mon, 0, 23, 59, 59, 999)
        where.date = { gte: start, lte: end }
      }

      if (staffId) where.staffId = staffId

      const records = await db.staffAttendance.findMany({
        where,
        include: { staff: { select: { name: true, department: true } } },
        orderBy: { date: 'desc' },
      })

      return NextResponse.json({ records })
    }

    // Update an attendance record (manual correction)
    if (action === 'update') {
      const access = await requireAuthAndRole(req, tenantId, ['JUNIOR_ADMIN', 'MAIN_ADMIN'])
      if (access instanceof NextResponse) return access

      const { id, data } = body
      if (typeof id !== 'string' || !id.trim() || !data || typeof data !== 'object' || Array.isArray(data)) {
        return NextResponse.json({ error: 'Valid attendance ID and update data are required.' }, { status: 400 })
      }

      // Explicit allowlist prevents callers from changing staffId, tenantId,
      // soft-delete state, or other server-managed ownership fields.
      const updateData: Record<string, unknown> = {}
      const allowedTextFields = ['status', 'checkInMethod', 'checkOutMethod', 'notes'] as const
      for (const field of allowedTextFields) {
        if (data[field] !== undefined) {
          if (data[field] !== null && typeof data[field] !== 'string') {
            return NextResponse.json({ error: `${field} must be text.` }, { status: 422 })
          }
          updateData[field] = data[field]
        }
      }

      const parseAttendanceDate = (value: unknown, field: string): Date | null => {
        if (value === null || value === '') return null
        if (typeof value !== 'string' && typeof value !== 'number') throw new Error('INVALID_DATE')
        const parsed = new Date(value)
        if (Number.isNaN(parsed.getTime())) throw new Error('INVALID_DATE')
        return parsed
      }
      try {
        if (data.checkIn !== undefined) updateData.checkIn = parseAttendanceDate(data.checkIn, 'checkIn')
        if (data.checkOut !== undefined) updateData.checkOut = parseAttendanceDate(data.checkOut, 'checkOut')
      } catch {
        return NextResponse.json({ error: 'Check-in and check-out values must be valid dates.' }, { status: 422 })
      }

      const updated = await db.$transaction(async (tx) => {
        const existing = await tx.staffAttendance.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
          select: { id: true, checkIn: true, checkOut: true },
        })
        if (!existing) throw new Error('ATTENDANCE_NOT_FOUND')

        const nextCheckIn = Object.prototype.hasOwnProperty.call(updateData, 'checkIn')
          ? updateData.checkIn as Date | null
          : existing.checkIn
        const nextCheckOut = Object.prototype.hasOwnProperty.call(updateData, 'checkOut')
          ? updateData.checkOut as Date | null
          : existing.checkOut
        if (nextCheckIn && nextCheckOut && nextCheckOut < nextCheckIn) {
          throw new Error('ATTENDANCE_INVALID_TIME_ORDER')
        }
        if (nextCheckIn && nextCheckOut) {
          updateData.workingHours = Math.round(((nextCheckOut.getTime() - nextCheckIn.getTime()) / 3600000) * 100) / 100
        } else if (Object.prototype.hasOwnProperty.call(updateData, 'checkIn') || Object.prototype.hasOwnProperty.call(updateData, 'checkOut')) {
          updateData.workingHours = 0
        }
        if (Object.keys(updateData).length === 0) throw new Error('ATTENDANCE_EMPTY_UPDATE')

        const changed = await tx.staffAttendance.updateMany({
          where: { id, tenantId: access.tenantId, isDeleted: false },
          data: updateData,
        })
        if (changed.count !== 1) throw new Error('ATTENDANCE_NOT_FOUND')

        const record = await tx.staffAttendance.findFirst({
          where: { id, tenantId: access.tenantId, isDeleted: false },
        })
        if (!record) throw new Error('ATTENDANCE_NOT_FOUND')

        await tx.auditLog.create({
          data: {
            tenantId: access.tenantId,
            userId: access.userId,
            userName: access.user.name,
            action: 'UPDATE',
            entityType: 'StaffAttendance',
            entityId: id,
            entityName: record.staffName,
            changes: JSON.stringify(updateData),
          },
        })
        return record
      }, { isolationLevel: 'Serializable' })

      triggerAutoBackup(access.tenantId, 'attendance:update')
      return NextResponse.json({ attendance: updated })
    }

    // Monthly summary
    if (action === 'monthly-summary') {
      // v6.30.3: SECURITY FIX — was missing auth entirely. Now requires auth +
      // tenant access before returning the monthly attendance summary.
      const access = await requireAuthAndTenant(req, tenantId)
      if (access instanceof NextResponse) return access

      const { month } = body // format: "2025-03"
      const [year, mon] = month.split('-').map(Number)
      const start = new Date(year, mon - 1, 1)
      const end = new Date(year, mon, 0, 23, 59, 59, 999)

      // Get all active staff
      const staffList = await db.staff.findMany({
        where: { tenantId: access.tenantId, isDeleted: false, isActive: true },
        select: { id: true, name: true, department: true },
      })

      // Get attendance records for the month
      const records = await db.staffAttendance.findMany({
        where: { tenantId: access.tenantId, isDeleted: false, date: { gte: start, lte: end } },
      })

      // Build summary per staff member
      const summary = staffList.map((staff) => {
        const staffRecords = records.filter((r) => r.staffId === staff.id)
        const present = staffRecords.filter((r) => r.status === 'PRESENT').length
        const absent = staffRecords.filter((r) => r.status === 'ABSENT').length
        const halfDay = staffRecords.filter((r) => r.status === 'HALF_DAY').length
        const leave = staffRecords.filter((r) => r.status === 'LEAVE').length
        const holiday = staffRecords.filter((r) => r.status === 'HOLIDAY').length
        const totalWorkingHours = staffRecords.reduce((sum, r) => sum + (r.workingHours || 0), 0)
        return {
          staffId: staff.id,
          staffName: staff.name,
          department: staff.department,
          present,
          absent,
          halfDay,
          leave,
          holiday,
          totalWorkingHours: Math.round(totalWorkingHours * 100) / 100,
        }
      })

      return NextResponse.json({ summary, month, totalStaff: staffList.length })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error('Attendance error:', error)
    if (error?.message === 'ATTENDANCE_NOT_FOUND') {
      return NextResponse.json({ error: 'Attendance record not found or already changed.' }, { status: 404 })
    }
    if (error?.message === 'ATTENDANCE_INVALID_TIME_ORDER') {
      return NextResponse.json({ error: 'Check-out time cannot be earlier than check-in time.' }, { status: 422 })
    }
    if (error?.message === 'ATTENDANCE_EMPTY_UPDATE') {
      return NextResponse.json({ error: 'No editable attendance fields were provided.' }, { status: 400 })
    }
    if (error?.code === 'P2034') {
      return NextResponse.json({ error: 'Attendance changed during this operation. Reload and try again.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
