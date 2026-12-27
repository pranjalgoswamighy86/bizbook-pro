export type ClarificationField =
  | 'targetModule'
  | 'stockTreatment'
  | 'rateMeaning'
  | 'taxTreatment'
  | 'accountingImpact'

export type ClarificationChoice = { label: string; value: string }
export type ClarificationQuestion = {
  id: string
  fileId: string
  field: ClarificationField
  question: string
  choices: ClarificationChoice[]
}
export type ClarificationAnswer = {
  fileId: string
  fileName: string
  field: ClarificationField
  question: string
  value: string
  label: string
}
export type ClarificationFileSummary = {
  fileId: string
  fileName?: string
  confidence?: unknown
  detectedDocumentType?: unknown
  warnings?: unknown
  ambiguousRows?: unknown
  columns?: unknown
}

const MODULE_CHOICES: ClarificationChoice[] = [
  { value: 'sales', label: 'Sales Register' },
  { value: 'purchases', label: 'Purchase Register' },
  { value: 'opening_stock', label: 'Inventory / Opening Stock (quantity and value only; no GL entry)' },
  { value: 'product_master', label: 'Product Master / Price List (no GL entry)' },
  { value: 'expenses', label: 'Expense Register' },
  { value: 'parties', label: 'Party List' },
  { value: 'bankTransactions', label: 'Bank Transactions' },
  { value: 'staff', label: 'Staff List' },
]

const FIELD_CHOICES: Record<ClarificationField, ClarificationChoice[]> = {
  targetModule: MODULE_CHOICES,
  stockTreatment: [
    { value: 'closing_as_opening_stock', label: 'Use Closing Balance as opening quantity (no GL entry)' },
    { value: 'stock_in_out_movements', label: 'Import Stock-In / Stock-Out as purchase / sales entries' },
    { value: 'product_master_only', label: 'Import product details only; leave quantities unchanged' },
  ],
  rateMeaning: [
    { value: 'mrp_tax_inclusive', label: 'MRP, tax-inclusive' },
    { value: 'base_price_tax_exclusive', label: 'Base price, tax-exclusive' },
    { value: 'selling_price', label: 'Selling price' },
    { value: 'purchase_price', label: 'Purchase price' },
  ],
  taxTreatment: [
    { value: 'tax_inclusive', label: 'Amounts include GST' },
    { value: 'tax_exclusive', label: 'GST is added to the amounts' },
    { value: 'not_applicable', label: 'No tax applies to this import' },
  ],
  accountingImpact: [
    { value: 'registers_with_ledger', label: 'Use transaction registers with normal ledger posting' },
    { value: 'master_records_only', label: 'Update inventory / master records only' },
  ],
}

const VALID_FIELDS = Object.keys(FIELD_CHOICES) as ClarificationField[]
const MODULES = ['sales', 'purchases', 'expenses', 'products', 'parties', 'staff', 'bankTransactions'] as const
const TARGET_TO_MODULE: Record<string, string> = {
  sales: 'sales',
  purchases: 'purchases',
  opening_stock: 'products',
  product_master: 'products',
  expenses: 'expenses',
  parties: 'parties',
  bankTransactions: 'bankTransactions',
  staff: 'staff',
}
const MODULE_TO_CATEGORY: Record<string, string> = {
  sales: 'sale_invoice',
  purchases: 'purchase_invoice',
  products: 'inventory_data',
  expenses: 'expense_data',
  parties: 'party_data',
  bankTransactions: 'bank_statement',
  staff: 'staff_data',
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxLength) : ''
}

function parseResponse(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/^\u0060{3}(?:json)?\s*/i, '').replace(/\s*\u0060{3}$/i, '')
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
    } catch { return null }
  }
}

export function collectImportColumnNames(value: unknown): string[] {
  const output = new Set<string>()
  const visit = (current: unknown, depth: number) => {
    if (depth > 5 || output.size >= 60 || current == null) return
    if (Array.isArray(current)) {
      for (const item of current.slice(0, 15)) {
        if (item && typeof item === 'object') visit(item, depth + 1)
        if (output.size >= 60) break
      }
      return
    }
    if (typeof current !== 'object') return
    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (['base64', 'dataUrl', 'password', 'token', '_rawResponse'].includes(key)) continue
      output.add(key.slice(0, 100))
      if (output.size >= 60) break
      if (child && typeof child === 'object') visit(child, depth + 1)
    }
  }
  visit(value, 0)
  return Array.from(output)
}

export function hasStockMovementSourceFields(value: unknown): boolean {
  const columns = collectImportColumnNames(value).map(name => name.toLowerCase().replace(/[^a-z0-9]/g, ''))
  const has = (patterns: RegExp[]) => columns.some(column => patterns.some(pattern => pattern.test(column)))
  const hasDate = has([/^date$/, /invoicedate/, /billdate/, /transactiondate/])
  const hasParty = has([/^party(name)?$/, /^customer(name)?$/, /^supplier(name)?$/, /^vendor(name)?$/])
  const hasSourceNumber = has([/invoiceno/, /invoicenumber/, /billno/, /billnumber/, /voucherno/, /vouchernumber/, /documentno/])
  const hasMovement = has([/stockin/, /stockout/, /inward/, /outward/, /^quantity$/, /^qty$/])
  return hasDate && hasParty && hasSourceNumber && hasMovement
}

function columnText(file: ClarificationFileSummary): string {
  return Array.isArray(file.columns) ? file.columns.map(item => cleanText(item, 100).toLowerCase()).join(' | ') : ''
}

function hasColumnAmbiguity(file: ClarificationFileSummary): boolean {
  const columns = columnText(file)
  const has = (pattern: RegExp) => pattern.test(columns)
  const type = cleanText(file.detectedDocumentType, 40).toLowerCase()
  const rateWithPrice = has(/\brate\b/) && has(/\bmrp\b|\bprice\b/)
  const stockFlow = has(/stock.?in|inward/) && has(/stock.?out|outward/) && has(/closing.?balance|closing.?stock|valuation/)
  const missingRegisterType = has(/party|customer|supplier/) && has(/date/) && has(/amount|total/) && !/sale|sales|purchase|expense/.test(columns) && ['unknown', 'mixed_data', 'manual_select'].includes(type)
  return rateWithPrice || stockFlow || missingRegisterType
}

function hasReviewSignal(file: ClarificationFileSummary): boolean {
  const confidence = Number(file.confidence)
  const documentType = cleanText(file.detectedDocumentType, 40).toLowerCase()
  const warnings = Array.isArray(file.warnings) ? file.warnings.map(item => cleanText(item, 300)).join(' ') : ''
  const ambiguousRows = Number(file.ambiguousRows || 0)
  return !Number.isFinite(confidence) || confidence < 0.65 ||
    ['unknown', 'mixed_data', 'manual_select'].includes(documentType) ||
    ambiguousRows > 0 || hasColumnAmbiguity(file) ||
    /ambiguous|unclear|incomplete|missing (?:a |the )?(?:party|invoice|date|rate|tax|gst)|mismatch|partial|unmapped|low confidence|not readable/i.test(warnings)
}

function fallbackField(file: ClarificationFileSummary): ClarificationField {
  const warnings = Array.isArray(file.warnings) ? file.warnings.map(item => cleanText(item, 300)).join(' ') : ''
  const columns = columnText(file)
  if (/stock|closing balance|valuation|stock-in|stock-out/i.test(warnings) || (/stock.?in|inward/.test(columns) && /stock.?out|outward/.test(columns) && /closing.?balance|closing.?stock|valuation/.test(columns))) return 'stockTreatment'
  if (/mrp|rate|price/i.test(warnings) || (/\brate\b/.test(columns) && /\bmrp\b|\bprice\b/.test(columns))) return 'rateMeaning'
  if (/gst|tax|inclusive|exclusive/i.test(warnings)) return 'taxTreatment'
  if (/ledger|balance|posting|accounting/i.test(warnings)) return 'accountingImpact'
  return 'targetModule'
}

function fallbackQuestion(file: ClarificationFileSummary, field: ClarificationField): ClarificationQuestion {
  const prompts: Record<ClarificationField, string> = {
    targetModule: 'Which BizBook Pro register should receive the records from this file?',
    stockTreatment: 'How should the stock quantities and valuation in this file be treated?',
    rateMeaning: 'What does the Rate / Price column represent in this file?',
    taxTreatment: 'Are the amounts tax-inclusive or tax-exclusive?',
    accountingImpact: 'Should this update transaction registers with ledger posting, or master records only?',
  }
  return {
    id: 'clarify-fallback-' + file.fileId + '-' + field,
    fileId: file.fileId,
    field,
    question: prompts[field],
    choices: FIELD_CHOICES[field],
  }
}

export function requiresImportClarification(files: ClarificationFileSummary[]): boolean {
  return files.some(hasReviewSignal)
}

export function normalizeClarificationQuestions(
  raw: unknown,
  files: ClarificationFileSummary[],
): { summary: string; questions: ClarificationQuestion[] } {
  const parsed = parseResponse(raw)
  if (!parsed) throw new Error('Local clarification response was not valid JSON.')
  const summary = cleanText(parsed.summary, 500) || 'The file review is complete. Confirm any highlighted mappings before preview.'
  const byId = new Map(files.map(file => [file.fileId, file]))
  const seen = new Set<string>()
  const questions: ClarificationQuestion[] = []

  if (Array.isArray(parsed.questions)) {
    for (const item of parsed.questions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const row = item as Record<string, unknown>
      const field = typeof row.field === 'string' && VALID_FIELDS.includes(row.field as ClarificationField)
        ? row.field as ClarificationField
        : null
      if (!field) continue
      const requestedFileId = cleanText(row.fileId, 120)
      const file = byId.get(requestedFileId) || (files.length === 1 ? files[0] : null)
      if (!file) continue
      const key = file.fileId + ':' + field
      if (seen.has(key)) continue
      const question = cleanText(row.question, 320)
      if (question.length < 12) continue
      seen.add(key)
      questions.push({
        id: 'clarify-' + questions.length + '-' + field,
        fileId: file.fileId,
        field,
        question,
        choices: FIELD_CHOICES[field],
      })
      if (questions.length >= 3) break
    }
  }

  const routePriority: ClarificationField[] = ['stockTreatment', 'targetModule', 'accountingImpact']
  const preferredRouteQuestions = new Map<string, ClarificationQuestion>()
  for (const question of questions) {
    if (!routePriority.includes(question.field)) continue
    const current = preferredRouteQuestions.get(question.fileId)
    if (!current || routePriority.indexOf(question.field) < routePriority.indexOf(current.field)) {
      preferredRouteQuestions.set(question.fileId, question)
    }
  }
  const compatibleQuestions = questions.filter(question =>
    !routePriority.includes(question.field) || preferredRouteQuestions.get(question.fileId)?.id === question.id
  )

  for (const file of files) {
    if (!hasReviewSignal(file) || compatibleQuestions.some(question => question.fileId === file.fileId)) continue
    if (compatibleQuestions.length >= 3) break
    compatibleQuestions.push(fallbackQuestion(file, fallbackField(file)))
  }
  return { summary, questions: compatibleQuestions }
}

export function normalizeFreeTextAnswer(field: ClarificationField, raw: string): ClarificationChoice | null {
  const label = cleanText(raw, 300)
  if (!label) return null
  const value = label.toLowerCase()
  const exact = FIELD_CHOICES[field].find(choice =>
    choice.value.toLowerCase() === value || choice.label.toLowerCase() === value)
  if (exact) return exact
  const explicitNegative = field === 'taxTreatment' && /^(?:no tax|without tax|not applicable)$/.test(value)
    ? 'not_applicable'
    : field === 'accountingImpact' && /^(?:no ledger|without ledger)$/.test(value)
      ? 'master_records_only'
      : null
  if (explicitNegative) return FIELD_CHOICES[field].find(choice => choice.value === explicitNegative) || null
  // Preserve ambiguous or negated replies for clarification instead of choosing
  // a matching keyword that could reverse the user's meaning.
  if (/\b(?:not|no|never|except|either|or)\b|don['’]t/.test(value)) return { value: 'free_text:' + label, label }
  if (field === 'targetModule') {
    const routes: Array<[RegExp, string]> = [
      [/\bsales?\b/, 'sales'],
      [/\bpurchases?\b|\b(?:vendor|supplier)\s+bill\b|\bbuying\b/, 'purchases'],
      [/\bexpenses?\b|\bexpenditure\b/, 'expenses'],
      [/\bbank\b|\bstatement\b/, 'bankTransactions'],
      [/\bstaff\b|\bemployees?\b|\bpayroll\b|\bsalary\b/, 'staff'],
      [/\b(?:party|customer|supplier)\s+list\b|\bdebtors?\b|\bcreditors?\b|^(?:party|customer|supplier)$/, 'parties'],
    ]
    const opening = /\bopening\s+stock\b|\binventory\b/.test(value)
    const product = /\bproduct\s+master\b|\bprice\s+list\b/.test(value)
    const matches = routes.filter(([pattern]) => pattern.test(value)).map(([, route]) => route)
    if (product) matches.push('product_master')
    else if (opening) matches.push('opening_stock')
    else if (/\bproducts?\b/.test(value)) matches.push('product_master')
    const choice = matches.length === 1 ? FIELD_CHOICES.targetModule.find(item => item.value === matches[0]) : null
    return choice || { value: 'free_text:' + label, label }
  }
  const patterns: Record<ClarificationField, Array<[RegExp, string]>> = {
    targetModule: [],
    stockTreatment: [
      [/closing|opening stock|balance as stock/, 'closing_as_opening_stock'],
      [/stock[- ]?in|stock[- ]?out|movement|purchase.*sale|sales.*purchase/, 'stock_in_out_movements'],
      [/master only|product only|without quantity/, 'product_master_only'],
    ],
    rateMeaning: [
      [/mrp|maximum retail/, 'mrp_tax_inclusive'],
      [/base price|tax exclusive|exclusive/, 'base_price_tax_exclusive'],
      [/selling|sale rate/, 'selling_price'],
      [/purchase|buying|cost price/, 'purchase_price'],
    ],
    taxTreatment: [
      [/inclusive|included/, 'tax_inclusive'],
      [/exclusive|added|plus gst/, 'tax_exclusive'],
      [/not applicable|no tax|without tax/, 'not_applicable'],
    ],
    accountingImpact: [
      [/master|inventory only|no ledger|without ledger/, 'master_records_only'],
      [/register|ledger|accounting|journal/, 'registers_with_ledger'],
    ],
  }
  const matches = new Set(patterns[field].filter(([pattern]) => pattern.test(value)).map(([, mapped]) => mapped))
  const mapped = matches.size === 1 ? Array.from(matches)[0] : null
  return mapped
    ? FIELD_CHOICES[field].find(choice => choice.value === mapped) || { value: mapped, label }
    : { value: 'free_text:' + label, label }
}

export function categoryForTargetModule(value: string): string | null {
  const targetModule = TARGET_TO_MODULE[value]
  return targetModule ? MODULE_TO_CATEGORY[targetModule] || null : null
}

export function allowedModulesForAnswers(answers: ClarificationAnswer[]): string[] | null {
  const constraints: string[][] = []
  for (const answer of answers) {
    if (answer.field === 'targetModule' && TARGET_TO_MODULE[answer.value]) constraints.push([TARGET_TO_MODULE[answer.value]])
    if (answer.field === 'stockTreatment') {
      if (answer.value === 'closing_as_opening_stock' || answer.value === 'product_master_only') constraints.push(['products'])
      if (answer.value === 'stock_in_out_movements') constraints.push(['sales', 'purchases'])
    }
    if (answer.field === 'accountingImpact') {
      if (answer.value === 'master_records_only') constraints.push(['products', 'parties', 'staff'])
      if (answer.value === 'registers_with_ledger') constraints.push(['sales', 'purchases', 'expenses'])
    }
  }
  if (constraints.length === 0) return null
  return MODULES.filter(module => constraints.every(allowed => allowed.includes(module)))
}

export function filterImportDataByAnswers(
  importData: Record<string, unknown>,
  answers: ClarificationAnswer[],
): Record<string, unknown> {
  const allowed = allowedModulesForAnswers(answers)
  if (!allowed) return importData
  return Object.fromEntries(MODULES.filter(module => allowed.includes(module) && Array.isArray(importData[module])).map(module => [module, importData[module]]))
}

export function buildMappingInstructions(answers: ClarificationAnswer[]): string {
  return answers.map(answer => 'USER CLARIFICATION: ' + JSON.stringify({
    fileName: cleanText(answer.fileName, 180),
    field: answer.field,
    confirmedValue: cleanText(answer.value, 300),
    confirmedLabel: cleanText(answer.label, 300),
    freeText: answer.value.startsWith('free_text:') ? cleanText(answer.value.slice(10), 300) : undefined,
  })).join('\n').slice(0, 2000)
}

