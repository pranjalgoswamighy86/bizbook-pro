export const SUPER_ADMIN_EMAIL = 'pranjalgoswamighy86@gmail.com'
export const LEGACY_SUPER_ADMIN_EMAIL = 'admin@bizbook.pro'

export function normalizeEmail(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase()
}

export function normalizeIndianPhone(value: string | null | undefined): string {
  let digits = (value || '').replace(/\D/g, '')
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('91')) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return digits
}

export function resolvePasswordResetEmail(value: string | null | undefined): string {
  const email = normalizeEmail(value)
  return email === LEGACY_SUPER_ADMIN_EMAIL ? SUPER_ADMIN_EMAIL : email
}

export const DUPLICATE_MOBILE_ERROR = 'This mobile number is already linked to another business'
export const DUPLICATE_EMAIL_ERROR = 'This email is already linked to another business'
export const ONE_BUSINESS_PER_IDENTITY_ERROR =
  'One mobile number or email address can be linked to only one business. To add another business, register it with a different mobile number and email address.'
