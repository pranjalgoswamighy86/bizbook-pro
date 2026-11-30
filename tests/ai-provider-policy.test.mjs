import test from 'node:test'
import assert from 'node:assert/strict'
import {
  allowsExternalFallback,
  isLocalLLMConfigured,
  isPrivateLocalLLMBaseUrl,
  resolveAIProviderMode,
} from '../.test-build/ai-provider-policy.js'

test('provider mode defaults to external and rejects unknown modes', () => {
  assert.equal(resolveAIProviderMode(undefined), 'external')
  assert.equal(resolveAIProviderMode(' LOCAL-FIRST '), 'local-first')
  assert.equal(resolveAIProviderMode('local-only'), 'local-only')
  assert.throws(() => resolveAIProviderMode('automatic'), /AI_PROVIDER_MODE must be/)
})

test('local inference accepts private Railway service URLs and localhost only', () => {
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('https://inference.railway.internal/v1'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('http://localhost:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('http://127.0.0.1:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('https://api.example.com'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal.attacker.example'), false)
})

test('local inference rejects embedded credentials, query strings, fragments and unsupported protocols', () => {
  assert.equal(isPrivateLocalLLMBaseUrl('http://user:secret@ollama.railway.internal:11434'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434?token=secret'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434#fragment'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('ftp://ollama.railway.internal:11434'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('not-a-url'), false)
})

test('local inference requires both a non-empty private endpoint and pinned model name', () => {
  assert.equal(isLocalLLMConfigured('http://ollama.railway.internal:11434', 'qwen3:4b-q4'), true)
  assert.equal(isLocalLLMConfigured('  ', 'qwen3:4b-q4'), false)
  assert.equal(isLocalLLMConfigured('http://ollama.railway.internal:11434', ' '), false)
  assert.equal(isLocalLLMConfigured(undefined, 'qwen3:4b-q4'), false)
})

test('external fallback is disabled for local-only and opt-in for local-first', () => {
  assert.equal(allowsExternalFallback('external', false), true)
  assert.equal(allowsExternalFallback('local-first', false), false)
  assert.equal(allowsExternalFallback('local-first', true), true)
  assert.equal(allowsExternalFallback('local-only', true), false)
})
