/**
 * Canonical email identity for new account registration.
 * Existing stored identities are not rewritten.
 */
export function normalizeRegistrationEmail(email: string): string {
  return email.trim().toLowerCase()
}
