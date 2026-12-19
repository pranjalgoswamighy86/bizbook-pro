import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSseNewlines, splitSseFrames, getSseData, resolveLocalLLMTimeoutMs, resolveLocalLLMIdleTimeoutMs, relayAbortSignal } from '../.test-build/local-llm-sse.js'
import { readFileSync } from 'node:fs'

const helpChatRoute = readFileSync('src/app/api/help-chat/route.ts', 'utf8')
const multiAI = readFileSync('src/lib/multi-ai.ts', 'utf8')

test('normalizes CRLF and CR line endings', () => {
  assert.equal(normalizeSseNewlines('data: one\r\n\r\ndata: two\r', true), 'data: one\n\ndata: two\n')
})

test('preserves CRLF split across chunks while parsing multiline SSE data', () => {
  let pending = ''
  const frames = []

  for (const chunk of ['data: {"x":\r', '\ndata: 1}\r', '\n\r', '\n']) {
    pending += chunk
    pending = normalizeSseNewlines(pending)
    const result = splitSseFrames(pending)
    frames.push(...result.frames)
    pending = result.remainder
  }

  pending = normalizeSseNewlines(pending, true)
  const final = splitSseFrames(pending)
  frames.push(...final.frames)

  assert.equal(frames.length, 1)
  assert.equal(getSseData(frames[0]), '{"x":\n1}')
  assert.equal(final.remainder, '')
})

test('normalizes a trailing CR when the SSE stream is finalized', () => {
  assert.equal(normalizeSseNewlines('data: final\r'), 'data: final\r')
  assert.equal(normalizeSseNewlines('data: final\r', true), 'data: final\n')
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

test('streaming Local LLM connects caller cancellation and removes its listener', () => {
  assert.match(multiAI, /relayAbortSignal\(options\.signal, controller\)/)
  assert.match(multiAI, /removeCallerAbortListener\(\)/)
})

test('relays a caller abort to the Local LLM request controller', () => {
  const caller = new AbortController()
  const inference = new AbortController()
  const removeListener = relayAbortSignal(caller.signal, inference)

  caller.abort()

  assert.equal(inference.signal.aborted, true)
  removeListener()
})

test('immediately relays an already-aborted caller signal', () => {
  const caller = new AbortController()
  caller.abort()
  const inference = new AbortController()

  const removeListener = relayAbortSignal(caller.signal, inference)

  assert.equal(inference.signal.aborted, true)
  removeListener()
})

test('removes the caller abort listener when inference finishes', () => {
  const caller = new AbortController()
  const inference = new AbortController()
  const removeListener = relayAbortSignal(caller.signal, inference)

  removeListener()
  caller.abort()

  assert.equal(inference.signal.aborted, false)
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
  assert.match(helpChatRoute, /timeoutMs:\s*120000,\s*idleTimeoutMs:\s*30000/)
})

test('streaming system prompt uses real paragraph separators, matching non-streaming inference', () => {
  assert.ok(multiAI.includes(".join('\\n\\n')"), 'streaming system prompt must join instructions with actual newlines')
})
