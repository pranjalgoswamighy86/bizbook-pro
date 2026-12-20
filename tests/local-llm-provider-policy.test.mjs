import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isLocalLLMConfigured, isPrivateLocalLLMBaseUrl, resolveAIProviderMode } from '../.test-build/ai-provider-policy.js'

const source = readFileSync('src/lib/multi-ai.ts', 'utf8')
const policy = readFileSync('src/lib/ai-provider-policy.ts', 'utf8')
const envExample = readFileSync('.env.example', 'utf8')
const assistantPrompt = readFileSync('src/lib/bizbook-system-knowledge.ts', 'utf8')
const helpChat = readFileSync('src/components/app/help-chat.tsx', 'utf8')

test('private local inference is the only provider mode and is the default', () => {
  assert.equal(resolveAIProviderMode(undefined), 'local-only')
  assert.equal(resolveAIProviderMode(' LOCAL-ONLY '), 'local-only')
  assert.throws(() => resolveAIProviderMode('external'), /must be local-only/)
  assert.throws(() => resolveAIProviderMode('local-first'), /must be local-only/)
  assert.ok(source.includes('resolveAIProviderMode(process.env.AI_PROVIDER_MODE)'))
  assert.ok(policy.includes("value || 'local-only'"))
  assert.ok(envExample.includes('AI_PROVIDER_MODE="local-only"'))
})

test('local inference requires a configured private endpoint and model identifier', () => {
  assert.ok(source.includes('LOCAL_LLM_BASE_URL'))
  assert.ok(source.includes('LOCAL_LLM_MODEL'))
  assert.ok(policy.includes("host.endsWith('.railway.internal')"))
  assert.ok(policy.includes('localhost'))
  assert.ok(policy.includes('!parsed.username && !parsed.password && !parsed.search && !parsed.hash'))
  assert.ok(source.includes('without embedded credentials'))
  assert.ok(source.includes('LOCAL_LLM_API_KEY'))
  assert.equal(isLocalLLMConfigured('http://ollama.railway.internal:11434', 'qwen2.5:3b'), true)
  assert.equal(isLocalLLMConfigured('https://inference.example.invalid', 'qwen2.5:3b'), false)
})

test('local adapter uses bounded chat-completions requests and JSON mode', () => {
  assert.ok(source.includes('/v1/chat/completions'))
  assert.ok(source.includes('LOCAL_LLM_TIMEOUT_MS'))
  assert.ok(source.includes('resolveLocalLLMTimeoutMs((options.timeoutMs ?? Number(process.env.LOCAL_LLM_TIMEOUT_MS)) || 90000'))
  assert.ok(source.includes('resolveLocalLLMIdleTimeoutMs(options.idleTimeoutMs)'))
  assert.ok(source.includes("response_format: { type: 'json_object' }"))
  assert.ok(source.includes('Local LLM returned an empty response'))
})

test('all literal inference endpoints are restricted to private local hosts', () => {
  const endpointLiterals = [...source.matchAll(/https?:\/\/[^\s"'\x60]+/g)].map(([value]) => value.replace(/[),;]+$/, ''))
  for (const endpoint of endpointLiterals) {
    assert.equal(isPrivateLocalLLMBaseUrl(endpoint), true, 'Inference endpoint must remain private and local')
  }
  assert.ok(!source.includes('AI_ALLOW_EXTERNAL_FALLBACK'))
  assert.ok(policy.includes("mode !== 'local-only'"))
})

test('image inputs require validated payloads and an explicitly configured private vision model', () => {
  assert.ok(source.includes('if (imageBase64 && !visionImage)'))
  assert.ok(source.includes('LOCAL_LLM_VISION_MODEL'))
  assert.ok(source.includes('getLocalLlmVisionImagePayload(imageBase64)'))
  assert.ok(source.includes('no external AI provider will receive this file'))
})

test('local inference errors expose only safe status and error-code summaries', () => {
  assert.ok(source.includes("console.error('[LocalLLM] Inference request failed:', detail)"))
  assert.ok(!/console\\.error\\([^\\n]*response\\.data/.test(source))
})

test('PranBhai is the customer-facing name of the private assistant', () => {
  assert.ok(assistantPrompt.includes('You are PranBhai'))
  assert.ok(helpChat.includes('PranBhai, your BizBook Pro AI assistant'))
  assert.ok(helpChat.includes("provider: 'PranBhai'"))
  assert.ok(helpChat.includes('                    PranBhai'))
  assert.ok(source.includes("provider: 'PranBhai'"))
})
