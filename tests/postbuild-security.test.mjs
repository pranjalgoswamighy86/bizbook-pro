import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const postbuild = fs.readFileSync(path.join(root, 'postbuild.js'), 'utf8')

test('standalone postbuild never copies environment secrets into the artifact', () => {
  assert.match(postbuild, /Runtime configuration[\s\S]*?must be injected by the deployment platform/)
  assert.match(postbuild, /Removing environment files from standalone output/)
  assert.match(postbuild, /rmRecursive\(path\.join\(STANDALONE_DIR, entry\)\)/)
  assert.doesNotMatch(postbuild, /fs\.copyFileSync\(envSrc/)
  assert.doesNotMatch(postbuild, /DATABASE_URL=file:/)
})

test('standalone postbuild excludes developer SQLite database files', () => {
  assert.match(postbuild, /Excluding local database files/)
  assert.match(postbuild, /db", "custom\.db/)
  assert.doesNotMatch(postbuild, /Copying database/)
  assert.doesNotMatch(postbuild, /fs\.copyFileSync\(dbSrc/)
})
