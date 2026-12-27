import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeClarificationQuestions,
  normalizeFreeTextAnswer,
  requiresImportClarification,
  allowedModulesForAnswers,
  filterImportDataByAnswers,
  buildMappingInstructions,
  categoryForTargetModule,
  hasStockMovementSourceFields,
} from '../.test-build/ai-import-clarification.js'

test('proactive clarification turns local model ambiguity into bounded dynamic questions', () => {
  const files = [{ fileId: 'file-1', fileName: 'stock.csv', confidence: 0.91, detectedDocumentType: 'inventory_data', warnings: [] }]
  const result = normalizeClarificationQuestions({
    summary: 'The Rate column is ambiguous.',
    questions: [{ fileId: 'file-1', field: 'rateMeaning', question: 'Does Rate mean MRP including GST or base price before GST?' }],
  }, files)

  assert.equal(result.questions.length, 1)
  assert.equal(result.questions[0].field, 'rateMeaning')
  assert.ok(result.questions[0].choices.some(choice => choice.value === 'mrp_tax_inclusive'))
  assert.ok(requiresImportClarification([{ ...files[0], confidence: 0.4 }]))
})

test('uncertain analysis always gets a safe fallback question when the model returns none', () => {
  const result = normalizeClarificationQuestions(
    { summary: 'The module is unclear.', questions: [] },
    [{ fileId: 'file-2', fileName: 'data.xlsx', confidence: 0.4, detectedDocumentType: 'unknown', warnings: [] }],
  )
  assert.equal(result.questions.length, 1)
  assert.equal(result.questions[0].field, 'targetModule')
})

test('multiple uncertain files receive questions in safe batches of at most three', () => {
  const files = Array.from({ length: 5 }, (_, index) => ({
    fileId: 'file-' + index,
    fileName: 'unknown-' + index + '.xlsx',
    confidence: 0.4,
    detectedDocumentType: 'unknown',
    warnings: [],
  }))
  const result = normalizeClarificationQuestions({ summary: 'Several files need mapping.', questions: [] }, files)
  assert.equal(result.questions.length, 3)
  assert.deepEqual(result.questions.map(question => question.fileId), ['file-0', 'file-1', 'file-2'])
})

test('stock-column ambiguity is surfaced even when model confidence is high', () => {
  const result = normalizeClarificationQuestions(
    { summary: 'Inventory review', questions: [] },
    [{ fileId: 'stock', fileName: 'stock.xlsx', confidence: 0.96, detectedDocumentType: 'inventory_data', warnings: [], columns: ['Product Name', 'Stock-In', 'Stock-Out', 'Closing Balance', 'Valuation'] }],
  )
  assert.equal(result.questions[0].field, 'stockTreatment')
})

test('conflicting routing questions are reduced to the most specific safe choice', () => {
  const result = normalizeClarificationQuestions({
    summary: 'Stock needs mapping.',
    questions: [
      { fileId: 'stock', field: 'targetModule', question: 'Which module should receive these rows?' },
      { fileId: 'stock', field: 'stockTreatment', question: 'Should Stock-In and Stock-Out become movement entries?' },
      { fileId: 'stock', field: 'accountingImpact', question: 'Should the sheet post ledger entries?' },
    ],
  }, [{ fileId: 'stock', confidence: 0.9, detectedDocumentType: 'inventory_data', columns: [] }])
  assert.deepEqual(result.questions.map(question => question.field), ['stockTreatment'])
})

test('confirmed module and stock choices constrain the import preview', () => {
  const answers = [
    { fileId: 'file-1', fileName: 'inventory.csv', field: 'targetModule', question: 'Choose a target.', value: 'product_master', label: 'Product Master / Price List' },
  ]
  assert.equal(categoryForTargetModule('product_master'), 'inventory_data')
  assert.deepEqual(allowedModulesForAnswers(answers), ['products'])
  assert.deepEqual(filterImportDataByAnswers({
    products: [{ name: 'Tea' }], sales: [{ invoiceNumber: 'S-1' }], purchases: [{ invoiceNumber: 'P-1' }],
  }, answers), { products: [{ name: 'Tea' }] })

  const movementAnswers = [{ ...answers[0], field: 'stockTreatment', value: 'stock_in_out_movements', label: 'Stock movements' }]
  assert.deepEqual(allowedModulesForAnswers(movementAnswers), ['sales', 'purchases'])
})

test('stock movement routing requires original source fields before it can post transactions', () => {
  assert.equal(hasStockMovementSourceFields({
    Sheet1: [
      { Date: '2026-01-01', 'Party Name': 'Supplier A', 'Bill No': 'B-1', 'Stock-In': 10 },
    ],
  }), true)
  assert.equal(hasStockMovementSourceFields({
    Sheet1: [{ Product: 'Tea', 'Stock-In': 10, 'Stock-Out': 2, 'Closing Balance': 8 }],
  }), false)
})

test('mapping instructions preserve only user-confirmed values and contain no assistant question text', () => {
  const instructions = buildMappingInstructions([{
    fileId: 'file-1',
    fileName: 'items.csv',
    field: 'rateMeaning',
    question: 'Assistant asks what Rate means.',
    value: 'purchase_price',
    label: 'Purchase price',
  }])
  assert.match(instructions, /USER CLARIFICATION/)
  assert.match(instructions, /purchase_price/)
  assert.doesNotMatch(instructions, /Assistant asks/)
})

test('mapping instruction payload remains within the API limit', () => {
  const instructions = buildMappingInstructions([{
    fileId: 'file-1',
    fileName: 'items.csv',
    field: 'rateMeaning',
    question: 'What does Rate mean?',
    value: 'free_text:' + 'x'.repeat(5000),
    label: 'x'.repeat(5000),
  }])
  assert.ok(instructions.length <= 2000)
})

test('clarification endpoint only analyzes and cannot post accounting records', () => {
  const route = readFileSync('src/app/api/ai-import/chat/route.ts', 'utf8')
  assert.match(route, /mode === 'clarify'/)
  assert.match(route, /analyzeWithAI/)
  assert.doesNotMatch(route, /\$transaction|journalEntry\.(?:create|update|delete)|inventoryItem\.(?:create|update|delete)|sale\.create|purchase\.create/)
  const ui = readFileSync('src/components/modules/ai-import-chat.tsx', 'utf8')
  assert.doesNotMatch(ui, /action['"]?\s*[:,]\s*['"]apply/)
})

test('free-text invoice routing respects the specified register', () => {
  assert.equal(normalizeFreeTextAnswer('targetModule', 'purchase invoice').value, 'purchases')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'sales invoice').value, 'sales')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'expense invoice').value, 'expenses')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'supplier bill').value, 'purchases')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'invoice').value, 'free_text:invoice')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'sales or purchases').value, 'free_text:sales or purchases')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'not sales').value, 'free_text:not sales')
})

test('ambiguous and negated replies do not silently select a mapping', () => {
  for (const [field, reply] of [
    ['taxTreatment', 'not inclusive'],
    ['taxTreatment', 'inclusive or exclusive'],
    ['rateMeaning', 'selling or purchase price'],
    ['rateMeaning', 'selling and purchase price'],
    ['rateMeaning', 'tax inclusive'],
    ['accountingImpact', 'not ledger'],
    ['stockTreatment', 'not opening stock'],
  ]) {
    assert.equal(normalizeFreeTextAnswer(field, reply).value, 'free_text:' + reply)
  }
  assert.equal(normalizeFreeTextAnswer('taxTreatment', 'no tax').value, 'not_applicable')
  assert.equal(normalizeFreeTextAnswer('accountingImpact', 'without ledger').value, 'master_records_only')
  assert.equal(normalizeFreeTextAnswer('targetModule', 'bankTransactions').value, 'bankTransactions')
})
