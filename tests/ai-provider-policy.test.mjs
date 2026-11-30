import test from 'node:test'
import assert from 'node:assert/strict'
import { isLocalLLMConfigured, isPrivateLocalLLMBaseUrl, resolveAIProviderMode } from '../.test-build/ai-provider-policy.js'
test('local-only is the default and hosted modes are rejected', () => {
  assert.equal(resolveAIProviderMode(undefined), 'local-only')
  assert.equal(resolveAIProviderMode(' LOCAL-ONLY '), 'local-only')
  assert.throws(() => resolveAIProviderMode('external'), /must be local-only/)
  assert.throws(() => resolveAIProviderMode('local-first'), /must be local-only/)
})
test('only private Railway and localhost endpoints are accepted', () => {
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('https://inference.railway.internal/v1'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('http://localhost:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('http://127.0.0.1:11434'), true)
  assert.equal(isPrivateLocalLLMBaseUrl('https://api.example.com'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal.attacker.example'), false)
})
test('credentials, query strings, fragments and unsupported protocols are rejected', () => {
  assert.equal(isPrivateLocalLLMBaseUrl('http://user:secret@ollama.railway.internal:11434'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434?token=secret'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('http://ollama.railway.internal:11434#fragment'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('ftp://ollama.railway.internal:11434'), false)
  assert.equal(isPrivateLocalLLMBaseUrl('not-a-url'), false)
})
test('local inference requires a private endpoint and model name', () => {
  assert.equal(isLocalLLMConfigured('http://ollama.railway.internal:11434', 'qwen2.5:3b'), true)
  assert.equal(isLocalLLMConfigured(' ', 'qwen2.5:3b'), false)
  assert.equal(isLocalLLMConfigured('http://ollama.railway.internal:11434', ' '), false)
  assert.equal(isLocalLLMConfigured(undefined, 'qwen2.5:3b'), false)
  assert.equal(isLocalLLMConfigured('https://api.example.com', 'qwen2.5:3b'), false)
})
