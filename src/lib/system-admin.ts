/**
 * Shared server-side allowlist for system administrator access.
 *
 * ADMIN_BYPASS_EMAILS accepts a comma-, semicolon-, or whitespace-separated
 * list. The individual variables remain supported for backwards compatibility.
 */
import { LEGACY_SUPER_ADMIN_EMAIL, normalizeEmail, SUPER_ADMIN_EMAIL } from '@/lib/tenant-identity'

export function getSystemAdminEmails(): Set<string> {
  const configuredList = (process.env.ADMIN_BYPASS_EMAILS || '')
    .split(/[,;\s]+/)
    .map(normalizeEmail)
    .filter(value => Boolean(value) && value !== LEGACY_SUPER_ADMIN_EMAIL)

  const individualEmails = [
    process.env.ADMIN_EMAIL,
    process.env.INFRA_OWNER_EMAIL,
    process.env.INFRASTRUCTURE_OWNER_EMAIL,
  ]
    .map(normalizeEmail)
    .filter(value => Boolean(value) && value !== LEGACY_SUPER_ADMIN_EMAIL)

  return new Set([...configuredList, ...individualEmails, SUPER_ADMIN_EMAIL])
}

export function isSystemAdminEmail(email: string | null | undefined): boolean {
  const normalizedEmail = normalizeEmail(email)
  return Boolean(normalizedEmail) && getSystemAdminEmails().has(normalizedEmail)
}
