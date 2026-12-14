import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('postbuild.js', 'utf8')

test('production post-build preserves native Prisma query engines without pruning', () => {
  assert.doesNotMatch(source, /unlinkSync\([^\n]*(?:prisma|engine)/i)
  assert.match(source, /finalPrismaEngines = fs\.existsSync\(finalPrismaClientDir\)/)
  assert.match(source, /hasLinuxPrismaEngine/)
  assert.match(source, /FATAL: No Linux Prisma native query engine remains/)
})

test('production post-build preserves and verifies the Prisma binary runtime', () => {
  assert.doesNotMatch(source, /unlinkSync\([^\n]*binary\.js/)
  assert.match(source, /finalPrismaBinaryRuntime = path\.join\(nmDest, "@prisma", "client", "runtime", "binary\.js"\)/)
  assert.match(source, /FATAL: Prisma binary\.js runtime is missing/)
})

test('production post-build keeps critical standalone parser and Next.js assets', () => {
  assert.match(source, /requiredRuntimeFiles/)
  assert.match(source, /required-server-files\.json/)
  assert.match(source, /routes-manifest\.json/)
  assert.match(source, /xlsx\.js/)
  assert.match(source, /pdfjs-dist/)
  assert.match(source, /FATAL: Required standalone runtime asset is missing/)
})
