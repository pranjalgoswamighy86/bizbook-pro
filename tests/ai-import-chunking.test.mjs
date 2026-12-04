import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chunkSpreadsheetRows,
  mergeSpreadsheetImportData,
  reconcileSourceRows,
  reconcileImportedRecordSources,
} from '../.test-build/ai-import-chunking.js'

test('chunks every sheet row within the configured row bound and preserves source row numbers', () => {
  const batches = chunkSpreadsheetRows({
    Sales: Array.from({ length: 7 }, (_, i) => ({ invoice: `INV-${i + 1}` })),
    Purchases: [{ bill: 'PUR-1' }, { bill: 'PUR-2' }],
  }, { maxRows: 3, maxChars: 10000 })

  assert.equal(batches.length, 3)
  assert.deepEqual(batches.flatMap(batch => batch.sourceRows), [
    ...Array.from({ length: 7 }, (_, i) => ({ sheet: 'Sales', row: i + 2 })),
    { sheet: 'Purchases', row: 2 },
    { sheet: 'Purchases', row: 3 },
  ])
  assert.ok(batches.every(batch => batch.sourceRows.length <= 3))
  assert.ok(batches.every(batch => batch.summary.includes('__bizbookSource')))
})

test('starts a new batch when the character budget would be exceeded', () => {
  const batches = chunkSpreadsheetRows({ Data: [{ value: 'a'.repeat(700) }, { value: 'b'.repeat(700) }] }, { maxRows: 50, maxChars: 1000 })
  assert.equal(batches.length, 2)
})

test('reconciliation reports missing, ambiguous and invalid source-row outcomes', () => {
  const batches = chunkSpreadsheetRows({ Data: [{ a: 1 }, { a: 2 }, { a: 3 }] })
  const result = reconcileSourceRows(batches, [
    { sheet: 'Data', row: 2, status: 'extracted' },
    { sheet: 'Data', row: 3, status: 'ambiguous' },
    { sheet: 'Other', row: 99, status: 'ignored' },
  ])
  assert.equal(result.expected, 3)
  assert.equal(result.accounted, 2)
  assert.equal(result.ambiguous, 1)
  assert.deepEqual(result.missing, [{ sheet: 'Data', row: 4 }])
  assert.equal(result.invalid.length, 1)
})

test('merge de-duplicates retry output only when source identities are present', () => {
  const record = { invoiceNumber: 'INV-1', _sourceRows: [{ sheet: 'Sales', row: 2 }] }
  const merged = mergeSpreadsheetImportData([
    { importData: { sales: [record, record] } },
    { importData: { sales: [{ invoiceNumber: 'same but no identity' }] } },
  ], ['sales', 'purchases'])
  assert.equal(merged.sales.length, 2)
  assert.deepEqual(merged.purchases, [])
})


test('processes more than 30 rows across multiple sheets without dropping source rows', () => {
  const batches = chunkSpreadsheetRows({
    Sales: Array.from({ length: 37 }, (_, index) => ({ invoice: `INV-${index + 1}` })),
    Purchases: Array.from({ length: 4 }, (_, index) => ({ bill: `PUR-${index + 1}` })),
  }, { maxRows: 15, maxChars: 14000 })

  const sourceRows = batches.flatMap(batch => batch.sourceRows)
  assert.equal(sourceRows.length, 41)
  assert.deepEqual(sourceRows.slice(0, 37), Array.from({ length: 37 }, (_, index) => ({ sheet: 'Sales', row: index + 2 })))
  assert.deepEqual(sourceRows.slice(37), Array.from({ length: 4 }, (_, index) => ({ sheet: 'Purchases', row: index + 2 })))
  assert.ok(batches.every(batch => batch.sourceRows.length <= 15))
})

test('duplicate source outcomes are detected and conflicting statuses are not silently accepted', () => {
  const batches = chunkSpreadsheetRows({ Data: [{ value: 'one' }, { value: 'two' }] })
  const result = reconcileSourceRows(batches, [
    { sheet: 'Data', row: 2, status: 'extracted' },
    { sheet: 'Data', row: 2, status: 'ignored' },
    { sheet: 'Data', row: 3, status: 'ambiguous' },
  ])

  assert.equal(result.expected, 2)
  assert.equal(result.accounted, 2)
  assert.equal(result.ambiguous, 1)
  assert.deepEqual(result.missing, [])
  assert.equal(result.duplicates.length, 1)
  assert.deepEqual(result.conflicts, [{ sheet: 'Data', row: 2 }])
})

test('extracted source rows must be linked to an imported record', () => {
  const batches = chunkSpreadsheetRows({ Sales: [{ invoice: 'INV-1' }, { invoice: 'INV-2' }] })
  const outcomes = [
    { sheet: 'Sales', row: 2, status: 'extracted' },
    { sheet: 'Sales', row: 3, status: 'extracted' },
  ]
  const coverage = reconcileImportedRecordSources(batches, outcomes, {
    sales: [{ invoiceNumber: 'INV-1', _sourceRows: [{ sheet: 'Sales', row: 2 }] }],
  }, ['sales'])

  assert.deepEqual(coverage.unrepresentedExtracted, [{ sheet: 'Sales', row: 3 }])
  assert.equal(coverage.untrackedRecords, 0)
  assert.equal(coverage.invalidRecordReferences, 0)
  assert.deepEqual(coverage.ignoredRowsWithRecords, [])
})

test('record coverage preserves identical business rows when their source rows differ', () => {
  const batches = chunkSpreadsheetRows({ Products: [{ name: 'Widget' }, { name: 'Widget' }] })
  const outcomes = [
    { sheet: 'Products', row: 2, status: 'extracted' },
    { sheet: 'Products', row: 3, status: 'extracted' },
  ]
  const records = [
    { name: 'Widget', _sourceRows: [{ sheet: 'Products', row: 2 }] },
    { name: 'Widget', _sourceRows: [{ sheet: 'Products', row: 3 }] },
  ]
  const merged = mergeSpreadsheetImportData([{ importData: { products: records } }], ['products'])
  const coverage = reconcileImportedRecordSources(batches, outcomes, merged, ['products'])

  assert.equal(merged.products.length, 2)
  assert.deepEqual(coverage.unrepresentedExtracted, [])
  assert.equal(coverage.untrackedRecords, 0)
})

test('record coverage flags missing identities, invalid references and ignored-row contradictions', () => {
  const batches = chunkSpreadsheetRows({ Data: [{ a: 1 }, { a: 2 }, { a: 3 }] })
  const outcomes = [
    { sheet: 'Data', row: 2, status: 'extracted' },
    { sheet: 'Data', row: 3, status: 'ignored' },
    { sheet: 'Data', row: 4, status: 'extracted' },
  ]
  const coverage = reconcileImportedRecordSources(batches, outcomes, {
    sales: [
      { invoiceNumber: 'UNTRACKED' },
      { invoiceNumber: 'BAD-REF', _sourceRows: [{ sheet: 'Other', row: 99 }] },
      { invoiceNumber: 'IGNORED', _sourceRows: [{ sheet: 'Data', row: 3 }] },
      { invoiceNumber: 'VALID', _sourceRows: [{ sheet: 'Data', row: 2 }] },
    ],
  }, ['sales'])

  assert.equal(coverage.untrackedRecords, 1)
  assert.equal(coverage.invalidRecordReferences, 1)
  assert.deepEqual(coverage.ignoredRowsWithRecords, [{ sheet: 'Data', row: 3 }])
  assert.deepEqual(coverage.unrepresentedExtracted, [{ sheet: 'Data', row: 4 }])
})


test('record coverage rejects source references that belong to another batch', () => {
  const batches = chunkSpreadsheetRows({
    Data: [{ value: 'one' }, { value: 'two' }],
  }, { maxRows: 1 })
  const firstBatch = batches[0]
  const coverage = reconcileImportedRecordSources(firstBatch ? [firstBatch] : [], [
    { sheet: 'Data', row: 2, status: 'extracted' },
  ], {
    sales: [{ invoiceNumber: 'WRONG-CHUNK', _sourceRows: [{ sheet: 'Data', row: 3 }] }],
  }, ['sales'])

  assert.deepEqual(coverage.unrepresentedExtracted, [{ sheet: 'Data', row: 2 }])
  assert.equal(coverage.invalidRecordReferences, 1)
})
