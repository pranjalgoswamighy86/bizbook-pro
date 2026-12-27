import test from 'node:test'
import assert from 'node:assert/strict'
import { splitBackupRows } from '../.test-build/backup-row-limit.js'

test('backup limits distinguish complete exports from truncated tables', () => {
  assert.deepEqual(splitBackupRows([1], 2), { rows: [1], truncated: false })
  assert.deepEqual(splitBackupRows([1, 2], 2), { rows: [1, 2], truncated: false })
  assert.deepEqual(splitBackupRows([1, 2, 3], 2), { rows: [1, 2], truncated: true })
  assert.throws(() => splitBackupRows([], 0), /Invalid backup row limit/)
})
