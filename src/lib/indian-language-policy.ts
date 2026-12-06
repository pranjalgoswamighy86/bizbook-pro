export const RESPONSE_LANGUAGE_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'auto', label: 'Auto-detect from my message' },
  { code: 'as', label: 'Assamese — অসমীয়া' },
  { code: 'bn', label: 'Bengali — বাংলা' },
  { code: 'brx', label: 'Bodo — बड़ो' },
  { code: 'doi', label: 'Dogri — डोगरी' },
  { code: 'gu', label: 'Gujarati — ગુજરાતી' },
  { code: 'hi', label: 'Hindi — हिन्दी' },
  { code: 'kn', label: 'Kannada — ಕನ್ನಡ' },
  { code: 'ks', label: 'Kashmiri — کٲشُر' },
  { code: 'kok', label: 'Konkani — कोंकणी' },
  { code: 'mai', label: 'Maithili — मैथिली' },
  { code: 'ml', label: 'Malayalam — മലയാളം' },
  { code: 'mni', label: 'Manipuri — মৈতৈলোন্' },
  { code: 'mr', label: 'Marathi — मराठी' },
  { code: 'ne', label: 'Nepali — नेपाली' },
  { code: 'or', label: 'Odia — ଓଡ଼ିଆ' },
  { code: 'pa', label: 'Punjabi — ਪੰਜਾਬੀ' },
  { code: 'sa', label: 'Sanskrit — संस्कृतम्' },
  { code: 'sat', label: 'Santali — ᱥᱟᱱᱛᱟᱲᱤ' },
  { code: 'sd', label: 'Sindhi — سنڌي' },
  { code: 'ta', label: 'Tamil — தமிழ்' },
  { code: 'te', label: 'Telugu — తెలుగు' },
  { code: 'ur', label: 'Urdu — اردو' },
] as const

export type ResponseLanguage = typeof RESPONSE_LANGUAGE_OPTIONS[number]['code']

const LANGUAGE_NAMES: Record<ResponseLanguage, string> = {
  en: 'English',
  auto: 'the same language as the latest customer message',
  as: 'Assamese (অসমীয়া)',
  bn: 'Bengali (বাংলা)',
  brx: 'Bodo (बड़ो)',
  doi: 'Dogri (डोगरी)',
  gu: 'Gujarati (ગુજરાતી)',
  hi: 'Hindi (हिन्दी)',
  kn: 'Kannada (ಕನ್ನಡ)',
  ks: 'Kashmiri (کٲشُر)',
  kok: 'Konkani (कोंकणी)',
  mai: 'Maithili (मैथिली)',
  ml: 'Malayalam (മലയാളം)',
  mni: 'Manipuri (মৈতৈলোন্)',
  mr: 'Marathi (मराठी)',
  ne: 'Nepali (नेपाली)',
  or: 'Odia (ଓଡ଼ିଆ)',
  pa: 'Punjabi (ਪੰਜਾਬੀ)',
  sa: 'Sanskrit (संस्कृतम्)',
  sat: 'Santali (ᱥᱟᱱᱛᱟᱲᱤ)',
  sd: 'Sindhi (سنڌي)',
  ta: 'Tamil (தமிழ்)',
  te: 'Telugu (తెలుగు)',
  ur: 'Urdu (اردو)',
}

const RESPONSE_LANGUAGE_CODES = new Set<string>(RESPONSE_LANGUAGE_OPTIONS.map(item => item.code))

export function resolveResponseLanguage(value: unknown): ResponseLanguage | null {
  if (value === undefined || value === null || value === '') return 'en'
  return typeof value === 'string' && RESPONSE_LANGUAGE_CODES.has(value)
    ? value as ResponseLanguage
    : null
}

export function buildResponseLanguageInstruction(language: ResponseLanguage, jsonMode = false): string {
  const target = LANGUAGE_NAMES[language]
  const languageRule = language === 'auto'
    ? 'Detect the language of the latest customer message and reply in that same language. If it is genuinely unclear, use English.'
    : `Write the complete response in ${target}.`
  return [
    'RESPONSE LANGUAGE POLICY:',
    languageRule,
    'Use the language’s normal native script. Keep BizBook Pro menu labels, product names, GST terms, account codes, invoice numbers, GSTINs, URLs and technical identifiers unchanged; briefly explain technical terms in the selected language.',
    'Do not mix languages unnecessarily. Do not translate numbers, currency values, statutory codes, JSON keys, enum values or machine-readable identifiers.',
    jsonMode
      ? 'JSON mode: return valid JSON only and preserve the exact requested keys, schema, enum values and data types. Translate natural-language text values only where the schema allows it.'
      : 'Use clear, natural wording suitable for Indian small-business users.',
  ].join(' ')
}
