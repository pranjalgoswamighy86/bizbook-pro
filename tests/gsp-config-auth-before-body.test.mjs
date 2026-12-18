import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/app/api/settings/gsp-config/route.ts', 'utf8')

for (const method of ['POST', 'DELETE']) {
  test(`GSP credential ${method} authenticates before parsing request data`, () => {
    const start = source.indexOf(`export async function ${method}(`)
    assert.ok(start >= 0, `${method} handler must exist`)
    const handler = source.slice(start)
    const auth = handler.indexOf('const sessionAuth = await requireAuth(req)')
    const reject = handler.indexOf('if (sessionAuth instanceof NextResponse) return sessionAuth')
    const parse = handler.indexOf('const body = await req.json()')
    assert.ok(auth >= 0 && reject > auth && parse > reject, 'session must be verified before credential JSON is parsed')
  })
}
