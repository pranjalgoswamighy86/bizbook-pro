import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const startup = readFileSync(new URL('../scripts/railway-start.js', import.meta.url), 'utf8');

test('destructive startup repair routines are opt-in and default to skipped', () => {
  assert.match(startup, /function runAutoRepairIfEnabled\(\)\s*\{\s*if \(process\.env\.ENABLE_STARTUP_DATA_REPAIR !== 'true'\)/);
  assert.match(startup, /function runSubscriptionDedupIfEnabled\(\)\s*\{\s*if \(process\.env\.ENABLE_STARTUP_SUBSCRIPTION_DEDUP !== 'true'\)/);
  assert.equal((startup.match(/runAutoRepairIfEnabled\(\);/g) || []).length, 3);
  assert.equal((startup.match(/runSubscriptionDedupIfEnabled\(\);/g) || []).length, 3);
  assert.equal((startup.match(/runAutoRepair\(\);/g) || []).length, 1);
  assert.equal((startup.match(/runSubscriptionDedup\(\);/g) || []).length, 1);
});

test('repair implementations remain available only behind their explicit wrappers', () => {
  assert.match(startup, /function runAutoRepair\(\)/);
  assert.match(startup, /function runSubscriptionDedup\(\)/);
  assert.match(startup, /ENABLE_STARTUP_DATA_REPAIR/);
  assert.match(startup, /ENABLE_STARTUP_SUBSCRIPTION_DEDUP/);
});
