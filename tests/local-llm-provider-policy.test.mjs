import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/lib/multi-ai.ts', 'utf8')
const policy = readFileSync('src/lib/ai-provider-policy.ts', 'utf8')
const envExample = readFileSync('.env.example', 'utf8')
const packageJson = readFileSync('package.json', 'utf8')

test('Local LLM is the only provider and is the default', () => {
  assert.match(source, /resolveAIProviderMode\\(process\\.env\\.AI_PROVIDER_MODE\\)/)
  assert.match(policy, /value \\|\\| 'local-only'/)
  assert.match(envExample, /AI_PROVIDER_MODE="local-only"/)
  assert.doesNotMatch(source, /GEMINI_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|ANTHROPIC_API_KEY|ZAI_API_KEY/)
  assert.doesNotMatch(source, /getZaiClient|GeminiProvider|OpenAIProvider|DeepSeekProvider|ClaudeProvider/)
  assert.doesNotMatch(packageJson, /z-ai-web-dev-sdk/)
})

test('local inference requires a configured private endpoint and model identifier', () => {
  assert.match(source, /LOCAL_LLM_BASE_URL/)
  assert.match(source, /LOCAL_LLM_MODEL/)
  assert.match(policy, /host\\.endsWith\\('\\.railway\\.internal'\\)/)
  assert.match(policy, /localhost/)
  assert.match(policy, /!parsed\\.username && !parsed\\.password && !parsed\\.search && !parsed\\.hash/)
  assert.match(source, /without embedded credentials/)
  assert.match(source, /LOCAL_LLM_API_KEY/)
})

test('local adapter uses OpenAI-compatible chat completions with bounded timeout and JSON mode', () => {
  assert.match(source, /\\/v1\\/chat\\/completions/)
  assert.match(source, /LOCAL_LLM_TIMEOUT_MS/)
  assert.match(source, /resolveLocalLLMTimeoutMs\\(\\(options\\.timeoutMs \\?\\? Number\\(process\\.env\\.LOCAL_LLM_TIMEOUT_MS\\)\\)/)
  assert.match(source, /response_format: \\{ type: 'json_object' \\}/)
  assert.match(source, /Local LLM returned an empty response/)
})

test('external modes and fallback are rejected rather than silently routing to hosted providers', () => {
  assert.match(policy, /mode !== 'local-only'/)
  assert.match(source, /Only local-only AI mode is supported/)
  assert.doesNotMatch(source, /AI_ALLOW_EXTERNAL_FALLBACK/)
  assert.doesNotMatch(source, /api\\.openai\\.com|generativelanguage\\.googleapis\\.com|api\\.deepseek\\.com|internal-api\\.z\\.ai/)
})

test('image inputs fail closed with an explicit text-only capability message', () => {
  assert.match(source, /if \\(imageBase64\\)/)
  assert.match(source, /private Local LLM is text-only/)
  assert.match(source, /no external AI provider will receive this file/)
})

test('local inference errors expose only safe status and error-code summaries', () => {
  assert.match(source, /console\\.error\\('\\[LocalLLM\\] Inference request failed:', detail\\)/)
  assert.doesNotMatch(source, /console\\.error\\([^\\n]*response\\.data/)
})
