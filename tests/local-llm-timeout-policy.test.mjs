import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveLocalLLMTimeoutMs, resolveLocalLLMIdleTimeoutMs } from '../.test-build/local-llm-sse.js'

test('local LLM overall timeout is bounded and accepts per-call overrides', () => {
  assert.equal(resolveLocalLLMTimeoutMs(undefined), 90000)
  assert.equal(resolveLocalLLMTimeoutMs(45000), 45000)
  assert.equal(resolveLocalLLMTimeoutMs(1000), 15000)
  assert.equal(resolveLocalLLMTimeoutMs(999999), 120000)
  assert.equal(resolveLocalLLMTimeoutMs(NaN), 90000)
})

test('stream idle timeout is independently bounded', () => {
  assert.equal(resolveLocalLLMIdleTimeoutMs(undefined), 15000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(8000), 8000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(1000), 5000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(999999), 30000)
})
