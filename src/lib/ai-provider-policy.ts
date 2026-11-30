export type AIProviderMode = 'local-only'
export function resolveAIProviderMode(value: string | undefined): AIProviderMode {
  const mode = (value || 'local-only').trim().toLowerCase()
  if (mode !== 'local-only') throw new Error('AI_PROVIDER_MODE must be local-only. Hosted AI providers are disabled.')
  return 'local-only'
}
export function isPrivateLocalLLMBaseUrl(value: string): boolean {
  if (!value.trim()) return false
  try {
    const parsed = new URL(value.trim()), host = parsed.hostname.toLowerCase()
    const privateHost = host.endsWith('.railway.internal') || host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
    return privateHost && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password && !parsed.search && !parsed.hash
  } catch { return false }
}
export function isLocalLLMConfigured(baseUrl: string | undefined, model: string | undefined): boolean {
  return Boolean(baseUrl?.trim() && model?.trim() && isPrivateLocalLLMBaseUrl(baseUrl))
}
