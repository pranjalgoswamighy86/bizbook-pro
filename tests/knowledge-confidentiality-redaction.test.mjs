import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

test('generated AI knowledge redacts legacy XML integration names from source text and paths', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bizbook-knowledge-'))
  try {
    const term = String.fromCharCode(84, 97, 108, 108, 121)
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'src', 'app', 'api'), { recursive: true })
    mkdirSync(path.join(root, 'src', 'lib'), { recursive: true })
    const builder = readFileSync('scripts/build-bizbook-knowledge.js', 'utf8')
    writeFileSync(path.join(root, 'scripts', 'build-bizbook-knowledge.js'), builder)
    writeFileSync(path.join(root, 'src', 'app', 'api', 'import.ts'), 'const note = "Imported from ' + term + ' XML";\n')
    writeFileSync(path.join(root, 'src', 'lib', term.toLowerCase() + '-export.ts'), 'export const tag = "' + term.toUpperCase() + 'MESSAGE";\n')
    execFileSync(process.execPath, ['scripts/build-bizbook-knowledge.js'], { cwd: root, stdio: 'pipe' })
    const index = readFileSync(path.join(root, 'src', 'lib', 'bizbook-source-index.json'), 'utf8')
    assert.equal(index.toLowerCase().includes(term.toLowerCase()), false)
    assert.match(index, /legacy XML integration/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('generated AI knowledge redacts emails, tenant ids, phones and skips tenant operation scripts', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bizbook-knowledge-pii-'))
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'src', 'lib'), { recursive: true })
    writeFileSync(path.join(root, 'scripts', 'build-bizbook-knowledge.js'), readFileSync('scripts/build-bizbook-knowledge.js', 'utf8'))
    writeFileSync(path.join(root, 'scripts', 'protect-tenants.js'), 'const x = "tenant-only-marker"\n')
    writeFileSync(path.join(root, 'src', 'lib', 'a.ts'), "const t = { tenantId: 'cmqo65a7w0008pl01awxi050c', email: 'someone.real@example.org', phone: '9876543210' }\n")
    execFileSync(process.execPath, ['scripts/build-bizbook-knowledge.js'], { cwd: root, stdio: 'pipe' })
    const index = readFileSync(path.join(root, 'src', 'lib', 'bizbook-source-index.json'), 'utf8')
    assert.equal(index.includes('someone.real'), false)
    assert.equal(index.includes('cmqo65a7w'), false)
    assert.equal(index.includes('9876543210'), false)
    assert.equal(index.includes('tenant-only-marker'), false)
    assert.match(index, /REDACTED EMAIL/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
