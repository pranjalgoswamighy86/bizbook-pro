import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (path) => readFileSync(path, 'utf8')
const batches = read('src/app/api/batches/route.ts')
const priceLists = read('src/app/api/price-lists/route.ts')
const audit = read('src/app/api/audit/route.ts')
const journal = read('src/app/api/journal-entries/route.ts')

test('batch inventory dropdown requires tenant authentication and scopes its query', () => {
  const block = batches.slice(batches.indexOf("if (action === 'inventory-items')"))
  assert.match(block, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(block, /where: \{ tenantId: access\.tenantId, isDeleted: false \}/)
})

test('batch creation validates the item belongs to the selected tenant', () => {
  const start = batches.indexOf("if (action === 'create')")
  const end = batches.indexOf("if (action === 'update')", start)
  const block = batches.slice(start, end)
  assert.match(block, /inventoryItem\.findFirst/)
  assert.match(block, /id: inventoryItemId, tenantId: access\.tenantId, isDeleted: false/)
  assert.match(block, /Number\.isFinite\(normalizedQuantity\)/)
  assert.match(block, /expiry date cannot be before the manufacturing date/i)
  assert.match(block, /tx\.auditLog\.create/)
})

test('price list inventory dropdown requires tenant authentication and scopes its query', () => {
  const block = priceLists.slice(priceLists.indexOf("if (action === 'inventory-items')"))
  assert.match(block, /requireAuthAndTenant\(req, tenantId\)/)
  assert.match(block, /where: \{ tenantId: access\.tenantId, isDeleted: false \}/)
})

test('price list writes reject foreign, duplicate and invalidly priced inventory items', () => {
  for (const action of ["if (action === 'create')", "if (action === 'set-prices')"]) {
    const start = priceLists.indexOf(action)
    assert.notEqual(start, -1)
    const nextAction = priceLists.indexOf("\n    if (action ===", start + action.length)
    const block = priceLists.slice(start, nextAction === -1 ? undefined : nextAction)
    assert.match(block, /tenantId: access\.tenantId, isDeleted: false/)
    assert.match(block, /Number\.isFinite\(itemPrice\)/)
    assert.match(block, /itemIds\.has\(item\.inventoryItemId\)/)
    assert.match(block, /db\.\$transaction/)
  }
})

test('audit filters require a role and junior admins cannot select another user', () => {
  const listStart = audit.indexOf("if (action === 'list')")
  const filterStart = audit.indexOf("if (action === 'filter-options')")
  const listBlock = audit.slice(listStart, audit.indexOf('// Create an audit log entry', listStart))
  const filterBlock = audit.slice(filterStart)
  assert.match(listBlock, /requireAuthAndRole\(req, tenantId, \['MAIN_ADMIN', 'JUNIOR_ADMIN'\]\)/)
  assert.match(listBlock, /!allowedUserIds\.includes\(userId\)/)
  assert.match(filterBlock, /requireAuthAndRole\(req, tenantId, \['MAIN_ADMIN', 'JUNIOR_ADMIN'\]\)/)
  assert.match(filterBlock, /where\.userId = \{ in: dataEntryUsers\.map/)
  assert.match(listBlock, /normalizedPageSize/)
  assert.match(listBlock, /Audit date range is invalid/)
})

test('audit log identity is taken from the authenticated actor', () => {
  const start = audit.indexOf("if (action === 'create')")
  const block = audit.slice(start, audit.indexOf('// Get filter options', start))
  assert.match(block, /userId: access\.userId/)
  assert.match(block, /userName: access\.user\.name/)
  assert.doesNotMatch(block, /userId: body\.userId/)
})

test('legacy journal auto-post writes are disabled', () => {
  assert.match(journal, /action === 'auto-post-sale' \|\| action === 'auto-post-purchase'/)
  assert.match(journal, /LEGACY_AUTO_POST_DISABLED/)
  assert.match(journal, /status: 410/)
})

test('batch update and delete mutations remain tenant-scoped and atomic with audit logs', () => {
  const updateStart = batches.indexOf("if (action === 'update')");
  const deleteStart = batches.indexOf("if (action === 'delete')", updateStart);
  const dropdownStart = batches.indexOf("if (action === 'inventory-items')", deleteStart);
  const updateBlock = batches.slice(updateStart, deleteStart);
  const deleteBlock = batches.slice(deleteStart, dropdownStart);

  assert.match(updateBlock, /tx\.batch\.updateMany\([\s\S]*?where: \{ id, tenantId: access\.tenantId, isActive: true \}/);
  assert.match(updateBlock, /isolationLevel: 'Serializable'/);
  assert.match(updateBlock, /tx\.auditLog\.create/);
  assert.match(updateBlock, /BATCH_EXPIRY_BEFORE_MANUFACTURE/);
  assert.doesNotMatch(updateBlock, /db\.batch\.update\(\{\s*where: \{ id \}/);

  assert.match(deleteBlock, /tx\.batch\.updateMany\([\s\S]*?where: \{ id, tenantId: access\.tenantId, isActive: true \}/);
  assert.match(deleteBlock, /isolationLevel: 'Serializable'/);
  assert.match(deleteBlock, /tx\.auditLog\.create/);
  assert.doesNotMatch(deleteBlock, /db\.batch\.update\(\{\s*where: \{ id \}/);
});

test('attendance manual corrections whitelist editable fields and enforce tenant scope', () => {
  const attendance = read('src/app/api/attendance/route.ts');
  const start = attendance.indexOf("if (action === 'update')");
  const end = attendance.indexOf('// Monthly summary', start);
  const block = attendance.slice(start, end);

  assert.match(block, /const allowedTextFields = \['status', 'checkInMethod', 'checkOutMethod', 'notes'\]/);
  assert.match(block, /where: \{ id, tenantId: access\.tenantId, isDeleted: false \}/);
  assert.match(block, /tx\.staffAttendance\.updateMany/);
  assert.match(block, /isolationLevel: 'Serializable'/);
  assert.match(block, /tx\.auditLog\.create/);
  assert.doesNotMatch(block, /staffAttendance\.update\(\{\s*where: \{ id \},\s*data\s*\}/);
  assert.doesNotMatch(block, /updateData\.tenantId|updateData\.staffId/);
});

test('attendance check-in and check-out lookups and writes are tenant-scoped', () => {
  const attendance = read('src/app/api/attendance/route.ts');
  const checkInStart = attendance.indexOf("if (action === 'check-in')");
  const checkOutStart = attendance.indexOf("if (action === 'check-out')", checkInStart);
  const listStart = attendance.indexOf("if (action === 'list')", checkOutStart);
  const checkIn = attendance.slice(checkInStart, checkOutStart);
  const checkOut = attendance.slice(checkOutStart, listStart);
  assert.match(checkIn, /where: \{ staffId, tenantId: access\.tenantId, date: attendanceDate, isDeleted: false \}/);
  assert.match(checkIn, /where: \{ id: existing\.id, tenantId: access\.tenantId, isDeleted: false \}/);
  assert.match(checkIn, /tenantId: access\.tenantId/);
  assert.match(checkOut, /where: \{ staffId, tenantId: access\.tenantId, date: attendanceDate, isDeleted: false \}/);
  assert.match(checkOut, /where: \{ id: existing\.id, tenantId: access\.tenantId, isDeleted: false \}/);
});


test('tenant owners receive effective MAIN_ADMIN authorization from shared role helpers', () => {
  const helpers = read('src/lib/api-helpers.ts');
  assert.match(helpers, /role: userTenant\.isOwner \? 'MAIN_ADMIN' : userTenant\.role/);
  assert.match(helpers, /isOwner: userTenant\.isOwner/);
});
