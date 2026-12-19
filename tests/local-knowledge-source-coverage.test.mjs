import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const builder = readFileSync('scripts/build-bizbook-knowledge.js', 'utf8')
const railway = JSON.parse(readFileSync('railway.json', 'utf8'))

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
  assert.match(builder, /!staleKnowledgeSources\\.has\\(rel\\)/)
})

test('Railway Nixpacks build regenerates the PranBhai knowledge index before Next.js compilation', () => {
  const command = railway.build.buildCommand
  const knowledgeStep = command.indexOf('node scripts/build-bizbook-knowledge.js')
  const nextBuildStep = command.indexOf('npx next build')
  const postbuildStep = command.indexOf('node postbuild.js')
  assert.ok(knowledgeStep >= 0, 'Railway build must generate the knowledge index')
  assert.ok(nextBuildStep > knowledgeStep, 'knowledge index must be generated before Next.js compilation')
  assert.ok(postbuildStep > nextBuildStep, 'standalone packaging must run after Next.js compilation')
})
