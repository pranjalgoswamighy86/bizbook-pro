import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const builder = readFileSync('scripts/build-bizbook-knowledge.js', 'utf8')

test('local knowledge builder indexes app workflows, desktop code, scripts and CI configuration', () => {
  for (const source of ["'src/app'", "'scripts'", "'.github/workflows'", "'electron'", "'prisma/schema.prisma'", "'next.config.ts'", "'tsconfig.json'"]) {
    assert.ok(builder.includes(source), `knowledge sources must include ${source}`)
  }
  assert.match(builder, /\\(ts\\|tsx\\|js\\|mjs\\|md\\|prisma\\|json\\|yml\\|yaml\\)/)
})

test('local knowledge builder excludes secrets, generated data and sensitive auth internals', () => {
  assert.match(builder, /\\.env/)
  assert.match(builder, /user-data/)
  assert.match(builder, /src\\\\app\\\\api\\\\\(admin\\|super-admin\\|internal\\|auth\\|security\)/)
  assert.match(builder, /generatedKnowledgePath/)
})
