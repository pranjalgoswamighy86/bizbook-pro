import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/lib/excel-backup.ts', 'utf8')

test('staff Excel exports exclude government identifiers and biometric references', () => {
  const staffConfigStart = source.indexOf("name: 'Staff'")
  const staffConfigEnd = source.indexOf("name: 'SalaryPayments'", staffConfigStart)
  assert.ok(staffConfigStart >= 0 && staffConfigEnd > staffConfigStart)
  const staffConfig = source.slice(staffConfigStart, staffConfigEnd)
  for (const field of ['aadhaar', 'pan', 'fingerprintId']) {
    assert.equal(staffConfig.includes(field), false, `staff export must not include ${field}`)
  }
})

test('legacy workbook imports cannot overwrite staff government or biometric fields', () => {
  const staffRestoreStart = source.indexOf("case 'Staff':")
  const staffRestoreEnd = source.indexOf("case 'Sales':", staffRestoreStart)
  assert.ok(staffRestoreStart >= 0 && staffRestoreEnd > staffRestoreStart)
  const staffRestore = source.slice(staffRestoreStart, staffRestoreEnd)
  for (const field of ['aadhaar:', 'pan:', 'fingerprintId:']) {
    assert.equal(staffRestore.includes(field), false, `staff restore must not write ${field}`)
  }
})

test('a partially restored workbook is reported as unsuccessful', () => {
  assert.match(source, /success:\s*errors\.length\s*===\s*0/)
  assert.doesNotMatch(source, /success:\s*errors\.length\s*===\s*0\s*\|\|\s*totalRestored\s*>\s*0/)
})
