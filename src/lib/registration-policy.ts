/**
 * Canonical email identity for new account registration.
 * Existing stored identities are canonicalized by the startup identity migration.
 */
export function normalizeRegistrationEmail(email: string): string {
  return email.trim().toLowerCase()
}
