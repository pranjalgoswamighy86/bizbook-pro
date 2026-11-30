import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const sources = Object.fromEntries(
  ['debtors', 'creditors', 'staff'].map(name => [
    name,
    readFileSync(`src/app/api/${name}/route.ts`, 'utf8'),
  ])
)

for (const [name, source] of Object.entries(sources)) {
  test(`${name} mutations enforce server-side roles and tenant-scoped writes`, () => {
    assert.match(source, /requireAuthAndRole\(req, tenantId/)
    assert.match(source, /tenantId: access\.tenantId, isDeleted: false/)
    assert.match(source, /updateMany\(/)
    assert.match(source, /deleted\.count !== 1|updateResult\.count !== 1/)
  })

  test(`${name} create and update paths use explicit editable field allowlists`, () => {
    assert.match(source, /const rawData = body\.data|data: rawData = body/)
    assert.match(source, /for \(const field of \[/)
    assert.doesNotMatch(source, /\.create\(\{ data: \{ \.\.\.body\.data/)
    assert.doesNotMatch(source, /\.update\(\{ where: \{ id \}, data \}/)
  })
}
