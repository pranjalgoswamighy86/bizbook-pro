import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const route = readFileSync('src/app/api/auto-backup/route.ts', 'utf8')
const post = route.slice(route.indexOf('export async function POST'), route.indexOf('export async function GET'))

test('auto-backup POST authenticates before consuming JSON or multipart request bodies', () => {
  const auth = post.indexOf('const auth = await requireAuth(req)')
  const contentType = post.indexOf("const contentType = req.headers.get('content-type')")
  const jsonRead = post.indexOf('readLimitedJson(req)')
  const multipartDispatch = post.indexOf('return handleFileUpload(req)')
  assert.ok(auth >= 0, 'POST must authenticate the session')
  assert.ok(contentType > auth, 'content type must be inspected only after authentication')
  assert.ok(jsonRead > auth, 'JSON body must not be buffered before authentication')
  assert.ok(multipartDispatch > auth, 'multipart body must not be buffered before authentication')
  assert.match(post.slice(0, contentType), /if \(auth instanceof NextResponse\) return auth/)
})
