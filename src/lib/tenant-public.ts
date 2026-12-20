// Tenant columns that must never leave the server: encrypted per-tenant GSP
// credentials (ciphertext is still secret material) and their bookkeeping.
const SERVER_ONLY_TENANT_FIELDS = [
  'gspClientIdEnc',
  'gspClientSecretEnc',
  'gspUsernameEnc',
  'gspPasswordEnc',
] as const

export function omitTenantSecrets<T extends Record<string, any> | null | undefined>(tenant: T): T {
  if (!tenant) return tenant
  const copy: Record<string, any> = { ...tenant }
  for (const field of SERVER_ONLY_TENANT_FIELDS) delete copy[field]
  return copy as T
}
