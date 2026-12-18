import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const routes = ["src/app/api/debtors/route.ts","src/app/api/price-lists/route.ts","src/app/api/staff/route.ts","src/app/api/creditors/route.ts","src/app/api/batches/route.ts","src/app/api/attendance/route.ts","src/app/api/receipts/route.ts","src/app/api/expenses/route.ts","src/app/api/products/route.ts","src/app/api/parties/route.ts","src/app/api/payments/route.ts","src/app/api/inventory/route.ts"]
for (const path of routes) {
  test(`${path} authenticates before parsing request JSON`, () => {
    const source = readFileSync(path, 'utf8')
    const start = source.indexOf('export async function POST')
    assert.ok(start >= 0, 'POST handler must exist')
    const post = source.slice(start)
    const auth = post.indexOf('const auth = await requireAuth(req)')
    const reject = post.indexOf('if (auth instanceof NextResponse) return auth')
    const parse = post.indexOf('const body = await req.json()')
    assert.ok(auth >= 0, 'POST must authenticate the session')
    assert.ok(reject > auth, 'unauthenticated requests must be rejected')
    assert.ok(parse > reject, 'request JSON must not be parsed before authentication')
  })
}
