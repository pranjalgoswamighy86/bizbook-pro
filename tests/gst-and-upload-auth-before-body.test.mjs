import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const cases = [
  ['src/app/api/einvoice/route.ts', 'const body = await req.json()'],
  ['src/app/api/eway-bill/route.ts', 'const parsed: unknown = await req.json()'],
  ['src/app/api/analyze-invoice/route.ts', 'body = await readLimitedJson(req)'],
  ['src/app/api/upload-logo/route.ts', 'const body = await req.json()'],
]
for (const [path, parseMarker] of cases) {
  test(`${path} authenticates before reading request data`, () => {
    const source = readFileSync(path, 'utf8')
    const start = source.indexOf('export async function POST')
    assert.ok(start >= 0)
    const post = source.slice(start)
    const auth = post.indexOf('const sessionAuth = await requireAuth(req)')
    const reject = post.indexOf('if (sessionAuth instanceof NextResponse) return sessionAuth')
    const parse = post.indexOf(parseMarker)
    assert.ok(auth >= 0 && reject > auth && parse > reject)
  })
}
