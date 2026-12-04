export type LocalLlmImportFileRejection = { code: 'LOCAL_LLM_IMAGE_UNSUPPORTED' | 'LOCAL_LLM_IMAGE_FORMAT_UNSUPPORTED' | 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED'; message: string }

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'])
const VISION_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp'])
export const MAX_LOCAL_VISION_IMAGE_BYTES = 5 * 1024 * 1024

/**
 * Validate a bounded inline image before it reaches the private Ollama vision
 * model. Check the actual file signature as well as the declared MIME type.
 */
export function getLocalLlmVisionImagePayload(dataUrl: string): { dataUrl: string; mimeType: string; byteLength: number } | null {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(String(dataUrl || '').trim())
  if (!match) return null

  const mimeType = match[1].toLowerCase()
  const encoded = match[2]
  if (encoded.length % 4 === 1) return null

  const bytes = Buffer.from(encoded, 'base64')
  if (!bytes.length || bytes.byteLength > MAX_LOCAL_VISION_IMAGE_BYTES) return null
  if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) return null

  const isPng = mimeType === 'image/png' && bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const isJpeg = mimeType === 'image/jpeg' && bytes.length >= 3 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const isWebp = mimeType === 'image/webp' && bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (!isPng && !isJpeg && !isWebp) return null

  return { dataUrl: dataUrl.trim(), mimeType, byteLength: bytes.byteLength }
}

/** Reject only formats the private vision workflow cannot safely process. */
export function getLocalLlmImportFileRejection(extension: string, scannedPdf = false): LocalLlmImportFileRejection | null {
  const ext = extension.trim().toLowerCase().replace(/^\./, '')
  if (IMAGE_EXTENSIONS.has(ext) && !VISION_IMAGE_EXTENSIONS.has(ext)) {
    return {
      code: 'LOCAL_LLM_IMAGE_FORMAT_UNSUPPORTED',
      message: 'This image format is not supported by private visual analysis. Upload a PNG, JPEG, or WebP image instead.',
    }
  }
  if (ext === 'pdf' && scannedPdf) {
    return {
      code: 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED',
      message: 'This PDF appears to contain scanned pages without extractable text. Scanned-PDF OCR is not yet enabled because the private page-rendering and OCR pipeline is not installed; upload individual PNG, JPEG, or WebP page images, or use a searchable PDF.',
    }
  }
  return null
}
