export type AIProviderMode = 'external' | 'local-first' | 'local-only'

export function resolveAIProviderMode(value: string | undefined): AIProviderMode {
  const mode = (value || 'external').trim().toLowerCase()
  if (mode === 'external' || mode === 'local-first' || mode === 'local-only') return mode
  throw new Error('AI_PROVIDER_MODE must be external, local-first, or local-only')
}

export function isPrivateLocalLLMBaseUrl(value: string): boolean {
  if (!value.trim()) return false
  try {
    const parsed = new URL(value.trim())
    const host = parsed.hostname.toLowerCase()
    const privateHost = host.endsWith('.railway.internal') || host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
    return privateHost &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username && !parsed.password && !parsed.search && !parsed.hash
  } catch {
    return false
  }
}

export function isLocalLLMConfigured(baseUrl: string | undefined, model: string | undefined): boolean {
  return Boolean(baseUrl?.trim() && model?.trim())
}

export function allowsExternalFallback(mode: AIProviderMode, explicitlyEnabled: boolean): boolean {
  return mode === 'external' || (mode === 'local-first' && explicitlyEnabled)
}
