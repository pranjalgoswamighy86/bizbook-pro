import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

for (const path of ['src/app/api/accounts/route.ts', 'src/app/api/tds/route.ts']) {
  test(`${path} authenticates before parsing request JSON`, () => {
    const source = readFileSync(path, 'utf8')
    const postStart = source.indexOf('export async function POST')
    assert.ok(postStart >= 0, 'POST handler must exist')
    const post = source.slice(postStart)
    const auth = post.indexOf('const auth = await requireAuth(req)')
    const reject = post.indexOf('if (auth instanceof NextResponse) return auth')
    const parse = post.indexOf('const body = await req.json()')
    assert.ok(auth >= 0, 'POST must authenticate the session')
    assert.ok(reject > auth, 'unauthenticated requests must be rejected')
    assert.ok(parse > reject, 'request JSON must not be parsed before authentication')
  })
}
