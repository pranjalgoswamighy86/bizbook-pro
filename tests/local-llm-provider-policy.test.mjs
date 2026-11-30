import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/lib/multi-ai.ts', 'utf8')
const policy = readFileSync('src/lib/ai-provider-policy.ts', 'utf8')
const envExample = readFileSync('.env.example', 'utf8')

test('local inference is opt-in and external mode remains the backwards-compatible default', () => {
  assert.match(source, /resolveAIProviderMode\(process\.env\.AI_PROVIDER_MODE\)/)
  assert.match(policy, /value \|\| 'external'/)
  assert.match(source, /mode === 'external' \|\| mode === 'local-first' \|\| mode === 'local-only'/)
  assert.match(envExample, /AI_PROVIDER_MODE="external"/)
})

test('local inference requires a configured private endpoint and pinned model identifier', () => {
  assert.match(source, /LOCAL_LLM_BASE_URL/)
  assert.match(source, /LOCAL_LLM_MODEL/)
  assert.match(policy, /host\.endsWith\('\.railway\.internal'\)/)
  assert.match(policy, /localhost/)
  assert.match(policy, /!parsed\.username && !parsed\.password && !parsed\.search && !parsed\.hash/)
  assert.match(source, /without embedded credentials/)
  assert.match(source, /LOCAL_LLM_API_KEY/)
})

test('local adapter uses OpenAI-compatible chat completions with bounded timeout and structured output', () => {
  assert.match(source, /\/v1\/chat\/completions/)
  assert.match(source, /LOCAL_LLM_TIMEOUT_MS/)
  assert.match(source, /Math\.min\(Math\.max\(Number\(process\.env\.LOCAL_LLM_TIMEOUT_MS\)/)
  assert.match(source, /response_format: \{ type: 'json_object' \}/)
  assert.match(source, /Local LLM returned an empty response/)
})

test('local-only and local-first policies do not silently leak prompts to external providers', () => {
  assert.match(source, /mode === 'local-only' \|\| \(mode === 'local-first' && !allowExternalFallback\)/)
  assert.match(source, /AI_ALLOW_EXTERNAL_FALLBACK === 'true'/)
  assert.match(source, /Local AI failed and external fallback is disabled by policy/)
})

test('image inputs are never silently downgraded to text-only local inference', () => {
  assert.match(source, /if \(imageBase64 && !provider\.analyzeVision\) continue/)
  assert.match(source, /does not advertise vision support/)
  assert.match(source, /external fallback is disabled/)
})

test('provider failures are logged as sanitized categories without dumping provider payloads', () => {
  assert.match(source, /function summarizeProviderError/)
  assert.match(source, /request_rejected/)
  assert.match(source, /rate_limited/)
  assert.match(source, /billing_or_balance/)
  assert.match(source, /network_timeout/)
  assert.doesNotMatch(source, /console\.error\('\[DeepSeek\]', err\.response\?\.data/)
})
