import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(path, 'utf8')
const attendance = read('src/app/api/attendance/route.ts')
const parties = read('src/app/api/parties/route.ts')
const debtors = read('src/app/api/debtors/route.ts')
const creditors = read('src/app/api/creditors/route.ts')
const products = read('src/app/api/products/route.ts')
const tds = read('src/app/api/tds/route.ts')
const autoBackup = read('src/app/api/auto-backup/route.ts')
const eway = read('src/app/api/eway-bill/route.ts')
const einvoice = read('src/app/api/einvoice/route.ts')

test('attendance check-in and check-out require a write role; corrections require admins', () => {
  for (const action of ['check-in', 'check-out']) {
    const start = attendance.indexOf(`if (action === '${action}')`)
    const next = attendance.indexOf("if (action === '", start + 1)
    assert.match(attendance.slice(start, next), /requireAuthAndRole\(req, tenantId, \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  }
  const start = attendance.indexOf("if (action === 'update')")
  const end = attendance.indexOf("if (action === 'monthly-summary')", start)
  assert.match(attendance.slice(start, end), /requireAuthAndRole\(req, tenantId, \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
})

test('party master and balance mutations are role restricted', () => {
  assert.match(parties, /requireAuthAndRole\(req, tenantId, Number\(data\?\.openingBalance/)
  assert.match(parties, /DIRECT_PARTY_BALANCE_ADJUSTMENT_DISABLED/)
  assert.match(parties, /action === 'delete'[\s\S]*?requireAuthAndRole\(req, tenantId, \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
})

test('product creation, editing and production use write roles; deletion is admin-only', () => {
  assert.match(products, /action === 'create'[\s\S]*?requireAuthAndRole\(req, tenantId, \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  assert.match(products, /action === 'update'[\s\S]*?requireAuthAndRole\(req, tenantId, \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  assert.match(products, /action === 'delete'[\s\S]*?requireAuthAndRole\(req, tenantId, \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  assert.match(products, /action === 'produce'[\s\S]*?requireAuthAndRole\(req, tenantId, \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
})

test('TDS journal side effects require write roles', () => {
  assert.match(tds, /const access = action === 'list'[\s\S]*?action === 'delete'/)
  assert.match(tds, /action === 'delete'[\s\S]*?\['JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
})

test('backup trigger remains restricted to the main administrator', () => {
  assert.match(autoBackup, /action === 'trigger'[\s\S]*?requireAuthAndRole\(req, tenantId, \['MAIN_ADMIN'\]\)/)
})

test('E-Way bill cancellation and extension require admin roles', () => {
  assert.match(eway, /cancel: \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
  assert.match(eway, /extend: \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
  assert.match(eway, /'update-status': \['DATA_ENTRY', 'JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
})

test('IRP cancellation requires an administrator role', () => {
  assert.match(einvoice, /action === 'cancel' \|\| action === 'cancel-irp'[\s\S]*?\['JUNIOR_ADMIN', 'MAIN_ADMIN'\]/)
})

test('debtor and creditor opening balances and deletion require administrator roles', () => {
  for (const route of [debtors, creditors]) {
    assert.match(route, /openingBalance !== 0 && access\.role === 'DATA_ENTRY'/)
    assert.match(route, /Number\(current\.openingBalance\) !== Number\(data\.openingBalance\)/)
    assert.match(route, /Opening balance changes require an administrator role/)
    assert.match(route, /action === 'delete'[\s\S]*?requireAuthAndRole\(req, tenantId, \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  }
})


test('attendance check-out is validated, ordered and idempotent under concurrent requests', () => {
  const start = attendance.indexOf("if (action === 'check-out')")
  const end = attendance.indexOf("// List attendance records", start)
  const block = attendance.slice(start, end)
  assert.match(block, /parseAttendanceInstant\(checkOutTime, now\)/)
  assert.match(block, /if \(checkOut < existing\.checkIn\)/)
  assert.match(block, /checkOut: null/)
  assert.match(block, /updateMany\(/)
  assert.match(block, /Already checked out/)
  assert.doesNotMatch(block, /staffAttendance\.update\(/)
})

test('attendance date and month filters reject malformed calendar input before querying', () => {
  assert.match(attendance, /function parseAttendanceDay/)
  assert.match(attendance, /function parseAttendanceMonth/)
  assert.match(attendance, /Date must be a valid YYYY-MM-DD calendar date/)
  assert.match(attendance, /Month must be a valid YYYY-MM value/)
  assert.match(attendance, /if \(!range\) return NextResponse\.json/)
})


test('attendance check-in uses conditional writes and handles unique-key races idempotently', () => {
  const start = attendance.indexOf("if (action === 'check-in')")
  const end = attendance.indexOf("// Check-out:", start)
  const block = attendance.slice(start, end)
  assert.match(block, /checkIn: null/)
  assert.match(block, /updateMany\(/)
  assert.match(block, /error\?\.code !== 'P2002'/)
  assert.match(block, /Already checked in/)
})
