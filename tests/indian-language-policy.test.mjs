import test from 'node:test'
import assert from 'node:assert/strict'
import { RESPONSE_LANGUAGE_OPTIONS, resolveResponseLanguage, buildResponseLanguageInstruction } from '../.test-build/indian-language-policy.js'
import { readFileSync } from 'node:fs'

test('English remains the default response language', () => {
  assert.equal(resolveResponseLanguage(undefined), 'en')
  assert.equal(resolveResponseLanguage(null), 'en')
  assert.equal(RESPONSE_LANGUAGE_OPTIONS[0].code, 'en')
})

test('offers all 22 Eighth Schedule languages plus English and auto-detect', () => {
  const codes = RESPONSE_LANGUAGE_OPTIONS.map(item => item.code)
  assert.equal(codes.length, 24)
  assert.deepEqual(codes.slice(2), ['as','bn','brx','doi','gu','hi','kn','ks','kok','mai','ml','mni','mr','ne','or','pa','sa','sat','sd','ta','te','ur'])
  assert.equal(new Set(codes).size, codes.length)
})

test('rejects unknown response language values rather than silently misrouting', () => {
  assert.equal(resolveResponseLanguage('xx'), null)
  assert.equal(resolveResponseLanguage(123), null)
  assert.equal(resolveResponseLanguage(''), 'en')
})

test('language instruction preserves native script, product terms and structured JSON contracts', () => {
  const hindi = buildResponseLanguageInstruction('hi', true)
  assert.match(hindi, /Hindi/)
  assert.match(hindi, /native script/)
  assert.match(hindi, /GSTINs/)
  assert.match(hindi, /preserve the exact requested keys/)
  assert.match(buildResponseLanguageInstruction('auto'), /same language as the latest customer message/)
  assert.match(buildResponseLanguageInstruction('en'), /complete response in English/)
})

test('local LLM adapter applies the response language policy to both inference paths', () => {
  const source = readFileSync('src/lib/multi-ai.ts', 'utf8')
  assert.match(source, /buildResponseLanguageInstruction\(options\.responseLanguage \?\? 'en'/)
  assert.equal((source.match(/buildResponseLanguageInstruction\(options\.responseLanguage/g) || []).length, 2)
})

test('Help Chat defaults to English and sends a validated language choice to local inference', () => {
  const route = readFileSync('src/app/api/help-chat/route.ts', 'utf8')
  const ui = readFileSync('src/components/app/help-chat.tsx', 'utf8')
  assert.match(route, /resolveResponseLanguage\(body\?\.responseLanguage\)/)
  assert.match(route, /responseLanguage,/)
  assert.match(ui, /useState<ResponseLanguage>\('en'\)/)
  assert.match(ui, /responseLanguage,/)
  assert.match(ui, /RESPONSE_LANGUAGE_OPTIONS\.map/)
})
