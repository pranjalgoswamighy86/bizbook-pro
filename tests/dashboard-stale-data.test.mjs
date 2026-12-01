import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync('src/components/modules/dashboard.tsx', 'utf8')

test('dashboard clears previously loaded financial figures before fetching a new tenant or date range', () => {
  const effectStart = source.indexOf("useEffect(() => {")
  const effectEnd = source.indexOf("  }, [tenantId, dateFilterType, dateFilterStart, dateFilterEnd])", effectStart)
  const effect = source.slice(effectStart, effectEnd)
  assert.ok(effect.includes('setData(null)'), 'old dashboard data must be cleared before the request')
  assert.ok(effect.includes('setError(null)'), 'previous request errors must be cleared')
  assert.ok(effect.indexOf('setData(null)') < effect.indexOf("authFetch('/api/reports'"), 'clear data before requesting the next tenant/date range')
})

test('dashboard shows a load error instead of leaving stale figures visible after a failed request', () => {
  assert.ok(source.includes("if (error && !data)"))
  assert.ok(source.includes("setError('Dashboard data could not be loaded. Please refresh and try again.')"))
  assert.ok(source.includes("if (!cancelled) setError("))
})
