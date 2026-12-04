import test from 'node:test'
import assert from 'node:assert/strict'
import { getLocalLlmImportFileRejection } from '../.test-build/ai-import-file-policy.js'

test('allows PNG/JPEG/WebP images and rejects GIF/BMP formats', () => {
  for (const extension of ['png', 'jpg', 'jpeg', 'webp']) assert.equal(getLocalLlmImportFileRejection(extension), null)
  for (const extension of ['gif', 'bmp']) {
    const rejection = getLocalLlmImportFileRejection(extension)
    assert.equal(rejection?.code, 'LOCAL_LLM_IMAGE_FORMAT_UNSUPPORTED')
    assert.match(rejection?.message || '', /PNG, JPEG, or WebP/i)
  }
})

test('rejects scanned PDFs with an explicit OCR limitation', () => {
  const rejection = getLocalLlmImportFileRejection('pdf', true)
  assert.equal(rejection?.code, 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED')
  assert.match(rejection?.message || '', /private page-rendering and OCR pipeline/i)
})

test('allows searchable PDFs and supported text formats', () => {
  assert.equal(getLocalLlmImportFileRejection('pdf'), null)
  assert.equal(getLocalLlmImportFileRejection('xlsx'), null)
  assert.equal(getLocalLlmImportFileRejection('.CSV'), null)
})
