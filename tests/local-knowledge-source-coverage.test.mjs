import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const builder = readFileSync('scripts/build-bizbook-knowledge.js', 'utf8')

test('local knowledge builder indexes app workflows, desktop code, scripts and CI configuration', () => {
  for (const source of ["'src/app'", "'scripts'", "'.github/workflows'", "'electron'", "'prisma/schema.prisma'", "'next.config.ts'", "'tsconfig.json'"]) {
    assert.ok(builder.includes(source), `knowledge sources must include ${source}`)
  }
  assert.ok(builder.includes("const allowed = /\\.(ts|tsx|js|mjs|md|prisma|json|yml|yaml)$/i"))
})

test('local knowledge builder excludes secrets, generated data and sensitive auth internals', () => {
  assert.match(builder, /\\.env/)
  assert.match(builder, /user-data/)
  assert.match(builder, /sensitiveSource =/)
  assert.match(builder, /generatedKnowledgePath/)
})

test('local knowledge excludes archived document generators with superseded technical guidance', () => {
  assert.match(builder, /staleKnowledgeSources = new Set/)
  assert.ok(builder.includes("'scripts/generate-docs.py'"))
  assert.ok(builder.includes("'scripts/build_backend_doc.py'"))
  assert.match(builder, /!staleKnowledgeSources\.has\(rel\)/)
})
