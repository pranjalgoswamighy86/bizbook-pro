import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('staff directory response minimizes sensitive and unrelated data', () => {
  const route = readFileSync('src/app/api/staff/route.ts', 'utf8')
  const start = route.indexOf("if (action === 'list')")
  const end = route.indexOf('// ============================================================', start)
  const block = route.slice(start, end)
  assert.match(block, /select: \{[\s\S]*?id: true[\s\S]*?name: true[\s\S]*?salaryPayments:/)
  assert.doesNotMatch(block, /aadhaar:\s*true|pan:\s*true|address:\s*true|fingerprintId:\s*true|biometricType:\s*true/)
  assert.match(block, /where: \{ isDeleted: false \}/)
  assert.match(block, /select: \{[\s\S]*?id: true[\s\S]*?month: true[\s\S]*?status: true/)
  assert.match(block, /take: 3/)
})
