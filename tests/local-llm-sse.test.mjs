import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSseNewlines, splitSseFrames, getSseData, resolveLocalLLMTimeoutMs, resolveLocalLLMIdleTimeoutMs } from '../.test-build/local-llm-sse.js'
import { readFileSync } from 'node:fs'

const helpChatRoute = readFileSync('src/app/api/help-chat/route.ts', 'utf8')

test('normalizes CRLF and CR line endings', () => {
  assert.equal(normalizeSseNewlines('data: one\r\n\r\ndata: two\r'), 'data: one\n\ndata: two\n')
})

test('splits complete frames and preserves incomplete tail', () => {
  const result = splitSseFrames('data: {"a":1}\n\ndata: {"b":2}')
  assert.deepEqual(result.frames, ['data: {"a":1}'])
  assert.equal(result.remainder, 'data: {"b":2}')
})

test('parses data lines, supports multiline SSE payload, ignores DONE', () => {
  assert.equal(getSseData('event: token\ndata: {"x":\ndata: 1}'), '{"x":\n1}')
  assert.equal(getSseData('data: [DONE]'), null)
  assert.equal(getSseData('event: ping'), null)
})

test('local LLM timeout helpers enforce safe total and idle bounds', () => {
  assert.equal(resolveLocalLLMTimeoutMs(120000), 120000)
  assert.equal(resolveLocalLLMTimeoutMs(300000), 120000)
  assert.equal(resolveLocalLLMTimeoutMs(1000), 15000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(30000), 30000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(60000), 30000)
  assert.equal(resolveLocalLLMIdleTimeoutMs(1000), 5000)
})

test('help chat allows the full bounded local inference and idle window', () => {
  assert.match(helpChatRoute, /timeoutMs: 120000, idleTimeoutMs: 30000/)
})
