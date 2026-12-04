import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  getLocalLlmImportFileRejection,
  getLocalLlmVisionImagePayload,
  MAX_LOCAL_VISION_IMAGE_BYTES,
} from '../.test-build/ai-import-file-policy.js'

const multiAI = readFileSync(new URL('../src/lib/multi-ai.ts', import.meta.url), 'utf8')
const aiImport = readFileSync(new URL('../src/app/api/ai-import/route.ts', import.meta.url), 'utf8')
const ui = readFileSync(new URL('../src/components/modules/ai-import.tsx', import.meta.url), 'utf8')

function dataUrl(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}
const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-payload')])
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const webpBytes = Buffer.from('RIFFxxxxWEBPVP8 ')

test('private vision image validator accepts PNG, JPEG and WebP signatures', () => {
  for (const [mime, bytes] of [
    ['image/png', pngBytes],
    ['image/jpeg', jpegBytes],
    ['image/webp', webpBytes],
  ]) {
    const result = getLocalLlmVisionImagePayload(dataUrl(mime, bytes))
    assert.ok(result)
    assert.equal(result.mimeType, mime)
    assert.equal(result.byteLength, bytes.byteLength)
  }
})

test('private vision image validator rejects spoofed, unsupported and oversized payloads', () => {
  assert.equal(getLocalLlmVisionImagePayload(dataUrl('image/png', jpegBytes)), null)
  assert.equal(getLocalLlmVisionImagePayload(dataUrl('application/pdf', pngBytes)), null)
  assert.equal(getLocalLlmVisionImagePayload('https://example.com/invoice.png'), null)
  const tooLarge = Buffer.alloc(MAX_LOCAL_VISION_IMAGE_BYTES + 1)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(tooLarge)
  assert.equal(getLocalLlmVisionImagePayload(dataUrl('image/png', tooLarge)), null)
})

test('AI Smart Import permits supported image types but rejects BMP and GIF', () => {
  assert.equal(getLocalLlmImportFileRejection('png'), null)
  assert.equal(getLocalLlmImportFileRejection('jpg'), null)
  assert.equal(getLocalLlmImportFileRejection('webp'), null)
  assert.equal(getLocalLlmImportFileRejection('bmp')?.code, 'LOCAL_LLM_IMAGE_FORMAT_UNSUPPORTED')
  assert.equal(getLocalLlmImportFileRejection('gif')?.code, 'LOCAL_LLM_IMAGE_FORMAT_UNSUPPORTED')
  assert.equal(getLocalLlmImportFileRejection('pdf', true)?.code, 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED')
})

test('vision requests use a dedicated private Ollama model and base64 image content', () => {
  assert.match(multiAI, /LOCAL_LLM_VISION_MODEL/)
  assert.match(multiAI, /model: activeModel/)
  assert.match(multiAI, /type: 'image_url', image_url: visionImage\.dataUrl/)
  assert.match(multiAI, /content: messageContent/)
  assert.match(multiAI, /getLocalLlmVisionImagePayload\(imageBase64\)/)
  assert.match(aiImport, /imageBase64 = parsedData\.base64/)
  assert.match(ui, /\.png,\.jpg,\.jpeg,\.webp/)
  const invoiceRoute = readFileSync(new URL('../src/app/api/analyze-invoice/route.ts', import.meta.url), 'utf8')
  assert.match(invoiceRoute, /imageDataUrl = invoiceImage/)
  assert.match(invoiceRoute, /analyzeWithAI\(prompt, pdfText \|\| undefined, imageDataUrl/)
  assert.match(multiAI, /External AI providers are disabled/)
})
