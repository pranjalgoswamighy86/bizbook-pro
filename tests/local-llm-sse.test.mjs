import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSseNewlines, splitSseFrames, getSseData } from '../.test-build/local-llm-sse.js'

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
