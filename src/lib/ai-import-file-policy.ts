export type LocalLlmImportFileRejection = { code: 'LOCAL_LLM_IMAGE_UNSUPPORTED' | 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED'; message: string }

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'])

/** The configured private local model accepts text only; never pretend to OCR images. */
export function getLocalLlmImportFileRejection(extension: string, scannedPdf = false): LocalLlmImportFileRejection | null {
  const ext = extension.trim().toLowerCase().replace(/^\\./, '')
  if (IMAGE_EXTENSIONS.has(ext)) {
    return {
      code: 'LOCAL_LLM_IMAGE_UNSUPPORTED',
      message: 'Image import is not available because the private Local LLM is text-only. Convert the document to a searchable PDF, CSV, or Excel file and upload it again.',
    }
  }
  if (ext === 'pdf' && scannedPdf) {
    return {
      code: 'LOCAL_LLM_SCANNED_PDF_UNSUPPORTED',
      message: 'This PDF appears to contain scanned pages without extractable text. OCR is not currently available in the private Local LLM workflow. Use a searchable PDF or convert the pages to text, CSV, or Excel before importing.',
    }
  }
  return null
}
