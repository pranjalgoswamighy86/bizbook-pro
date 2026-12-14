import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/tds/route.ts', 'utf8')

test('legacy TDS history parser captures section and supplier from journal description', () => {
  const parserLine = route.split('\n').find(line => line.includes('const match = String(je.description'))
  assert.ok(parserLine, 'legacy journal description parser must remain present')
  assert.ok(parserLine.includes(String.raw\`match(/TDS u\/s (\S+): (.+?) -/)\`), 'section token must use a non-whitespace matcher')

  const description = 'TDS u/s 194C: Example Supplier - Payment'
  const match = description.match(/TDS u\/s (\S+): (.+?) -/)
  assert.deepEqual(match?.slice(1), ['194C', 'Example Supplier'])
})
