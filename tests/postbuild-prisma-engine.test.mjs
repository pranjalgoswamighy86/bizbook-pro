import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('postbuild.js', 'utf8')

test('production post-build retains native Prisma query engines', () => {
  assert.match(source, /Retaining \\$\{retainedPrismaEngines\.length\} native Prisma query-engine binaries/)
  assert.doesNotMatch(source, /fs\.unlinkSync\(path\.join\(prismaEnginesDir, engine\)\)/)
  assert.match(source, /finalPrismaEngines = fs\.existsSync\(finalPrismaClientDir\)/)
  assert.match(source, /hasLinuxPrismaEngine/)
  assert.match(source, /FATAL: No Linux Prisma native query engine remains after cleanup/)
})

test('production post-build retains and verifies the Prisma binary runtime', () => {
  assert.doesNotMatch(source, /fs\.unlinkSync\(binaryJs\)/)
  assert.match(source, /finalPrismaBinaryRuntime = path\.join\(nmDest, "@prisma", "client", "runtime", "binary\.js"\)/)
  assert.match(source, /FATAL: Prisma binary\.js runtime is missing after cleanup/)
})
