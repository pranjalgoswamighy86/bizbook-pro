import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const settings = readFileSync('src/components/modules/settings.tsx', 'utf8')

test('company details stack on mobile and wrap long email, GST, and address values', () => {
  assert.ok(settings.includes('grid grid-cols-1 gap-x-4 gap-y-3 text-sm sm:grid-cols-2'))
  assert.equal((settings.match(/className="min-w-0"/g) || []).length >= 6, true)
  assert.equal((settings.match(/\[overflow-wrap:anywhere\]/g) || []).length >= 5, true)
  assert.ok(settings.includes('Email:'))
  assert.ok(settings.includes('GST:'))
  assert.ok(settings.includes('Address:'))
})
