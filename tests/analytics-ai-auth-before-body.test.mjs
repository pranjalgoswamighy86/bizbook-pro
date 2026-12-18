import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const routes = ["src/app/api/ai-valuation/route.ts","src/app/api/autocomplete/route.ts","src/app/api/reports/route.ts","src/app/api/journal-entries/route.ts","src/app/api/ai-import/chat/route.ts","src/app/api/ai-smart-search/route.ts"]
for (const path of routes) {
  test(`${path} authenticates before parsing request JSON`, () => {
    const source = readFileSync(path, 'utf8')
    const start = source.indexOf('export async function POST')
    assert.ok(start >= 0)
    const post = source.slice(start)
    const auth = post.indexOf('const sessionAuth = await requireAuth(req)')
    const reject = post.indexOf('if (sessionAuth instanceof NextResponse) return sessionAuth')
    const parse = post.indexOf('await req.json()')
    assert.ok(auth >= 0 && reject > auth && parse > reject)
  })
}
