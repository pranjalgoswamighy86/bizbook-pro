import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const routePath = 'src/app/api/purchases/route.ts'
const source = readFileSync(routePath, 'utf8')

test('purchase API authenticates before parsing request JSON or looking up tenant data', () => {
  const start = source.indexOf('export async function POST')
  assert.ok(start >= 0, 'POST handler must exist')
  const post = source.slice(start)
  const auth = post.indexOf('const auth = await requireAuth(req)')
  const reject = post.indexOf('if (auth instanceof NextResponse) return auth')
  const parse = post.indexOf('const body = await req.json()')
  assert.ok(auth >= 0, 'POST must authenticate the session')
  assert.ok(reject > auth, 'unauthenticated requests must be rejected')
  assert.ok(parse > reject, 'request JSON must not be parsed before authentication')
  assert.equal(post.includes('db.tenant.findUnique'), false, 'tenant existence must not be disclosed before membership authorization')
})

test('purchase writes use an explicit client-editable field allowlist', () => {
  assert.match(source, /function pickPurchaseWriteData\(value: unknown\)/)
  assert.match(source, /const data = \{ \.\.\.pickPurchaseWriteData\(body\.data\), tenantId: access\.tenantId, createdBy: access\.userId \} as Prisma\.PurchaseUncheckedCreateInput/)
  assert.match(source, /const data = pickPurchaseWriteData\(body\.data\)/)
  assert.doesNotMatch(source, /const \{ id, data \} = body/)
})
