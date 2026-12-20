#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')

const root = process.cwd()
const sources = [
  'src/app',
  'src/lib',
  'src/components',
  'scripts',
  '.github/workflows',
  'electron',
  'prisma/schema.prisma',
  'docs',
  'README.md',
  'package.json',
  'next.config.ts',
  'tsconfig.json',
  'postbuild.js',
  'railway.json',
]
const excluded = /(^|\/)(\.env[^/]*|secrets?|private|uploads?|user-data|backups?|node_modules|\.next|dist|build|generated|coverage|\.git)(\/|$)/i
const sensitiveSource = /(^|\/)src\/app\/api\/(admin|super-admin|internal|auth|security)(\/|$)|(^|\/)src\/lib\/.*(crypto|credential|session|password|security|rate-limit)/i
const allowed = /\.(ts|tsx|js|mjs|md|prisma|json|yml|yaml)$/i
// Keep legacy interchange protocol identifiers out of model context while preserving
// the compatible export implementation in the application.
const confidentialTerm = String.fromCharCode(84, 97, 108, 108, 121)
const confidentialPattern = new RegExp(confidentialTerm, 'gi')
function sanitizeKnowledgeText(value) {
  return String(value)
    .replace(confidentialPattern, '[legacy XML integration]')
    // Never expose credentials or bearer material in model context, even when
    // they were accidentally committed into a documentation or example file.
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED JWT]')
    // Redact personal data: email addresses, tenant/user ids and phone numbers.
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[REDACTED EMAIL]')
    .replace(/(tenantId|userId|tenant_id|user_id)(\s*[:=]\s*)(["'`])c[a-z0-9]{20,30}\3/g, '$1$2$3[REDACTED ID]$3')
    .replace(/(?<![\d.])(?:\+91[ -]?)?[6-9]\d{9}(?![\d.])/g, '[REDACTED PHONE]')
    .replace(/((?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password|passwd|private[_-]?key)\s*[:=]\s*)(["'`]?)[^\s"'`,;]+/gi, '$1$2[REDACTED]')
}

const MAX_FILE_BYTES = 250_000
const MAX_CHUNKS = 3500
const CHUNK_LINES = 45
const OVERLAP = 4

function walk(rel) {
  const full = path.join(root, rel)
  if (!fs.existsSync(full)) return []
  if (fs.statSync(full).isFile()) return [rel]
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.posix.join(rel, entry.name)
    if (excluded.test(child)) return []
    return entry.isDirectory() ? walk(child) : allowed.test(child) ? [child] : []
  })
}

const generatedKnowledgePath = 'src/lib/bizbook-source-index.json'
// Historical document generators contain superseded deployment and AI-provider guidance.
// Keep them in the repository for archival regeneration, but never present them to PranBhai.
// One-off tenant operation scripts name real tenants/users; never index them.
const tenantOperationScript = /(^|\/)scripts\/(audit-tahigo|audit-tenant|tahigo-tenant|protect-tenants|find-tenant|dedupe-subscriptions|import-sales-purchases|import-sarma|final-import|try-api-import|seed-admin|seed-dev-admin|migrate-passwords)/i
const staleKnowledgeSources = new Set([
  'scripts/generate-docs.py',
  'scripts/build_backend_doc.py',
])
// Never ingest the previous generated index into its own next build. Doing so
// creates self-referential chunks and can preserve stale knowledge indefinitely.
const files = [...new Set(sources.flatMap(walk))].filter(rel =>
  rel !== generatedKnowledgePath && !staleKnowledgeSources.has(rel) && !tenantOperationScript.test(rel) && !excluded.test(rel) && !sensitiveSource.test(rel)
).sort()
const chunks = []
for (const rel of files) {
  const full = path.join(root, rel)
  if (fs.statSync(full).size > MAX_FILE_BYTES) continue
  let content
  try { content = fs.readFileSync(full, 'utf8') } catch { continue }
  content = sanitizeKnowledgeText(content)
  const safePath = sanitizeKnowledgeText(rel)
  const lines = content.split(/\r?\n/)
  const title = sanitizeKnowledgeText(path.basename(rel))
  let start = 0
  while (start < lines.length && chunks.length < MAX_CHUNKS) {
    const end = Math.min(start + CHUNK_LINES, lines.length)
    const excerpt = lines.slice(start, end).join('\n').trim()
    if (excerpt) chunks.push({ path: safePath, title, startLine: start + 1, endLine: end, text: excerpt.slice(0, 1700) })
    if (end === lines.length) break
    start = end - OVERLAP
  }
}
const out = path.join(root, 'src/lib/bizbook-source-index.json')
fs.writeFileSync(out, JSON.stringify(chunks))
console.log('[BizBook Knowledge Index] Indexed ' + files.length + ' source/doc files into ' + chunks.length + ' chunks (' + Buffer.byteLength(JSON.stringify(chunks)) + ' bytes).')
