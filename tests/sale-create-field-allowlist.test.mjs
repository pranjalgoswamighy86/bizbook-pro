import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/sales/route.ts', 'utf8')

test('sale creation only accepts explicitly editable business fields', () => {
  const fieldsStart = route.indexOf('const SALE_CREATE_FIELDS = [')
  const fieldsEnd = route.indexOf('] as const', fieldsStart)
  assert.ok(fieldsStart >= 0 && fieldsEnd > fieldsStart, 'sale creation field allowlist must exist')
  const fields = route.slice(fieldsStart, fieldsEnd)
  for (const field of ['tenantId', 'createdBy', 'id', 'isDeleted', 'deletedAt', 'version', 'einvoiceIrn', 'einvoiceAckNo', 'ewayBillNo', 'ewayBillStatus']) {
    assert.equal(fields.includes(`'${field}'`), false, `${field} must remain server-controlled`)
  }
  const createStart = route.indexOf("if (action === 'create')")
  const updateStart = route.indexOf('// UPDATE SALE', createStart)
  const create = route.slice(createStart, updateStart)
  assert.match(create, /pickSaleCreateData\(body\.data\)/)
  assert.doesNotMatch(create, /\.\.\.body\.data/)
})
