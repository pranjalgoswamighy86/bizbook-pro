import test from 'node:test';
import assert from 'node:assert/strict';
import { sendSmsTextOnly } from '../.test-build/sms-text.js';

const originalEnv = {
  apiKey: process.env.TWOFACTOR_API_KEY,
  template: process.env.TWOFACTOR_TEMPLATE_NAME,
  sender: process.env.TWOFACTOR_SENDER_ID,
};
const originalFetch = global.fetch;

function configure() {
  process.env.TWOFACTOR_API_KEY = 'test-key';
  process.env.TWOFACTOR_TEMPLATE_NAME = 'BizBook Pro';
  process.env.TWOFACTOR_SENDER_ID = 'BIZBOK';
}

test('uses the documented custom-OTP SMS path and sends text only', async () => {
  configure();
  let requestedUrl;
  let requestOptions;
  global.fetch = async (url, options) => {
    requestedUrl = String(url);
    requestOptions = options;
    return { ok: true, status: 200, json: async () => ({ Status: 'Success', Details: 'mock-session' }) };
  };

  try {
    const result = await sendSmsTextOnly({ to: '9876543210', otp: '123456', purpose: 'register' });
    const parsed = new URL(requestedUrl);
    assert.equal(parsed.pathname, '/API/V1/test-key/SMS/919876543210/123456/BizBook%20Pro');
    assert.equal(parsed.searchParams.get('sid'), 'BIZBOK');
    assert.equal(requestOptions.method, 'GET');
    assert.equal(result.ok, true);
    assert.equal(result.sessionId, 'mock-session');
    assert.equal(requestedUrl.includes('VOICE'), false);
    assert.equal(requestedUrl.includes('CALLS'), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('normalizes 0091-prefixed Indian numbers', async () => {
  configure();
  let requestedUrl;
  global.fetch = async url => {
    requestedUrl = String(url);
    return { ok: true, status: 200, json: async () => ({ Status: 'Success' }) };
  };
  try {
    const result = await sendSmsTextOnly({ to: '0091 98765 43210', otp: '654321', purpose: 'register' });
    assert.equal(result.ok, true);
    assert.equal(new URL(requestedUrl).pathname.includes('/919876543210/'), true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('fails closed when API key or approved template is missing', async () => {
  delete process.env.TWOFACTOR_API_KEY;
  process.env.TWOFACTOR_TEMPLATE_NAME = 'BizBook Pro';
  const result = await sendSmsTextOnly({ to: '9876543210', otp: '123456', purpose: 'register' });
  assert.equal(result.ok, false);
  assert.match(result.error, /not configured/);
});

test('rejects invalid phone numbers without making a network request', async () => {
  configure();
  let called = false;
  global.fetch = async () => {
    called = true;
    throw new Error('must not be called');
  };
  try {
    const result = await sendSmsTextOnly({ to: '12345', otp: '123456', purpose: 'register' });
    assert.equal(result.ok, false);
    assert.equal(called, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('reports non-JSON provider responses as a delivery failure', async () => {
  configure();
  global.fetch = async () => ({ ok: false, status: 404, json: async () => { throw new Error('not JSON'); } });
  try {
    const result = await sendSmsTextOnly({ to: '9876543210', otp: '123456', purpose: 'register' });
    assert.equal(result.ok, false);
    assert.match(result.error, /non-JSON response \(HTTP 404\)/);
  } finally {
    global.fetch = originalFetch;
  }
});

test.after(() => {
  if (originalEnv.apiKey === undefined) delete process.env.TWOFACTOR_API_KEY;
  else process.env.TWOFACTOR_API_KEY = originalEnv.apiKey;
  if (originalEnv.template === undefined) delete process.env.TWOFACTOR_TEMPLATE_NAME;
  else process.env.TWOFACTOR_TEMPLATE_NAME = originalEnv.template;
  if (originalEnv.sender === undefined) delete process.env.TWOFACTOR_SENDER_ID;
  else process.env.TWOFACTOR_SENDER_ID = originalEnv.sender;
  global.fetch = originalFetch;
});
