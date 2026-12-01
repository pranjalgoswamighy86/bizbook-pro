import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/app/help-chat.tsx', 'utf8')

test('help chat batches token updates instead of rerendering for every token', () => {
  assert.match(source, /setTimeout\(flushStreamedMessage, 50\)/)
  assert.match(source, /scheduleStreamedMessage\(\)/)
  assert.match(source, /timestamp === assistantTimestamp/)
})

test('help chat avoids repeated smooth scrolling while streaming on mobile', () => {
  assert.match(source, /chatContainerRef/)
  assert.match(source, /shouldAutoScrollRef/)
  assert.match(source, /container\.scrollTop = container\.scrollHeight/)
  assert.match(source, /overscroll-contain/)
  assert.doesNotMatch(source, /scrollIntoView\(\{\s*behavior:\s*'smooth'/)
})
