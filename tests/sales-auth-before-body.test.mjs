import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/sales/route.ts', 'utf8')
const post = route.slice(route.indexOf('export async function POST'), route.indexOf('// ============================================================\n// GET'))

test('sales POST authenticates the session before parsing request JSON', () => {
  const auth = post.indexOf('const auth = await requireAuth(req)')
  const reject = post.indexOf('if (auth instanceof NextResponse) return auth')
  const parse = post.indexOf('const body = await req.json()')
  assert.ok(auth >= 0, 'sales POST must authenticate the session')
  assert.ok(reject > auth, 'unauthenticated requests must be rejected')
  assert.ok(parse > reject, 'request JSON must not be parsed before authentication')
})
