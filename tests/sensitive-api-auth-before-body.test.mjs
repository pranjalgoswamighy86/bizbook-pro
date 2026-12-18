import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

for (const path of ["src/app/api/audit/route.ts","src/app/api/ledger/route.ts","src/app/api/backup/route.ts","src/app/api/repair/route.ts","src/app/api/help-chat/route.ts"]) {
  test(`${path} authenticates before parsing request JSON`, () => {
    const source = readFileSync(path, 'utf8')
    const start = source.indexOf('export async function POST')
    assert.ok(start >= 0)
    const post = source.slice(start)
    const auth = post.indexOf('const sessionAuth = await requireAuth(req)')
    const reject = post.indexOf('if (sessionAuth instanceof NextResponse) return sessionAuth')
    const parse = post.indexOf('const body = await req.json()')
    assert.ok(auth >= 0 && reject > auth && parse > reject)
  })
}

test('AI Import authenticates before multipart or file parsing', () => {
  const source = readFileSync('src/app/api/ai-import/route.ts', 'utf8')
  const start = source.indexOf('export async function POST')
  const post = source.slice(start)
  const auth = post.indexOf('const sessionAuth = await requireAuth(req)')
  const reject = post.indexOf('if (sessionAuth instanceof NextResponse) return sessionAuth')
  const dispatch = post.indexOf('return await handleFileUpload(req)')
  assert.ok(auth >= 0 && reject > auth && dispatch > reject)
})
