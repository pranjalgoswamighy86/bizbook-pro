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
