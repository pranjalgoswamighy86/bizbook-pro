import test from 'node:test'
import assert from 'node:assert/strict'
import { getLocalLlmImportFileRejection } from '../.test-build/ai-import-file-policy.js'

test('rejects image formats when the local model is text-only', () => {
  for (const extension of ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']) {
    const rejection = getLocalLlmImportFileRejection(extension)
    assert.equal(rejection?.code, 'LOCAL_LLM_IMAGE_UNSUPPORTED')
    assert.match(rejection?.message || '', /text-only/i)
  }
})

test('rejects scanned PDFs with an explicit OCR limitation', () => {
  const rejection = getLocalLlmImportFileRejection('pdf', true)
  assert.equal(rejection?.code, 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED')
  assert.match(rejection?.message || '', /OCR is not currently available/i)
})

test('allows searchable PDFs and supported text formats', () => {
  assert.equal(getLocalLlmImportFileRejection('pdf'), null)
  assert.equal(getLocalLlmImportFileRejection('xlsx'), null)
  assert.equal(getLocalLlmImportFileRejection('.CSV'), null)
})
