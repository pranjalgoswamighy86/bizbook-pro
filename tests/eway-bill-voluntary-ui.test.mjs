import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('sale list permits voluntary E-Way Bill generation below the general value threshold', () => {
  const source = readFileSync('src/components/modules/sale-register.tsx', 'utf8')
  const button = source.match(/\{s\.invoiceStatus !== 'QUOTATION' && !s\.ewayBillNo && \([\s\S]*?<\/Button>\s*\)\}/)
  assert.ok(button, 'E-Way Bill action should remain available for non-quotation sales without an EWB')
  assert.doesNotMatch(button[0], /totalAmount\s*>=\s*50000/)
  assert.match(button[0], /required or voluntary E-Way Bill/)
})


test('manual E-Way Bill entry accepts both supported number lengths', () => {
  const source = readFileSync('src/components/modules/sale-register.tsx', 'utf8')
  const start = source.indexOf('const handleSaveManualEwb')
  const end = source.indexOf('const handlePrintInvoice', start)
  const handler = source.slice(start, end)
  assert.match(handler, /\/\^\(\?:\\d\{12\}\\|\\d\{14\}\)\$\/)
  assert.doesNotMatch(handler, /\^\\d\{12\}\$/)
  assert.match(handler, /12-digit or 14-digit EWB number/)
})
