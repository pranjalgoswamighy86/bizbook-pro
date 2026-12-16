import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
const ui = readFileSync('src/components/modules/staff-salary.tsx', 'utf8')

test('staff directory exposes payroll fields only to authorized payroll roles', () => {
  const start = route.indexOf("if (action === 'list')")
  const end = route.indexOf('// ============================================================', start)
  const block = route.slice(start, end)
  assert.match(block, /const canViewPayroll = \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\.includes\(access\.role\)/)
  assert.match(block, /\.\.\.\(canViewPayroll \? \{ salary: true \} : \{\}\)/)
  assert.match(block, /\.\.\.\(canViewPayroll \? \{ salaryPayments:/)
  assert.match(block, /where: \{ isDeleted: false \}/)
  assert.match(block, /take: 3/)
  assert.doesNotMatch(block, /aadhaar:\s*true|pan:\s*true|address:\s*true|fingerprintId:\s*true|biometricType:\s*true/)
})

test('staff create and update reject payroll and identity fields for non-payroll roles', () => {
  const sensitiveGuardCount = (route.match(/Payroll and identity details require payroll-management access/g) || []).length
  assert.equal(sensitiveGuardCount, 2)
  assert.match(route, /select: \{ id: true, name: true, phone: true, email: true, role: true, department: true, joinDate: true, isActive: true \}/)
})

test('staff screen hides salary, payment history and sensitive inputs from non-payroll roles', () => {
  assert.match(ui, /const canViewPayroll = user\?\.role === 'JUNIOR_ADMIN' \|\| user\?\.role === 'MAIN_ADMIN'/)
  assert.match(ui, /canViewPayroll && <TableHead className="text-right">Salary/)
  assert.match(ui, /canViewPayroll && <TableHead>Last Paid/)
  assert.match(ui, /canViewPayroll && <div><Label>Monthly Salary/)
  assert.match(ui, /canViewPayroll && <div><Label>Aadhaar/)
  assert.match(ui, /if \(canViewPayroll\) Object\.assign\(data/)
})


test('salary history is restricted to payroll roles and excludes deleted records', () => {
  const start = route.indexOf("if (action === 'salary-history')")
  const end = route.indexOf('// ============================================================', start)
  const block = route.slice(start, end)
  assert.match(block, /requireAuthAndRole\(req, tenantId, \['JUNIOR_ADMIN', 'MAIN_ADMIN'\]\)/)
  assert.doesNotMatch(block, /requireAuthAndTenant/)
  assert.match(block, /typeof staffId !== 'string' \|\| !staffId\.trim\(\)/)
  assert.match(block, /where: \{ staffId, tenantId: access\.tenantId, isDeleted: false \}/)
})


test('staff usage-limit reads and writes stay within the authorized tenant', () => {
  const start = route.indexOf("if (action === 'set-usage-limit')")
  const end = route.indexOf("return NextResponse.json({ error: 'Invalid action'", start)
  const block = route.slice(start, end)
  assert.equal((block.match(/userId_tenantId: \\{ userId: targetUserId, tenantId: access\\.tenantId \\}/g) || []).length, 2)
  assert.match(block, /where: \{ tenantId: access\.tenantId, \.\.\.roleFilter \}/)
  assert.match(block, /subscription: \{ is: \{ tenantId: access\.tenantId \} \}/)
  assert.doesNotMatch(block, /tenantId: ut\.tenantId/)
})
