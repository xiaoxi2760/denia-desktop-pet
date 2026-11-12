'use strict';
/* 陪伴设备配置存储：safeStorage 替身测试（真实 Electron safeStorage 验证另行记录）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createCompanionConfigStore, SAFE_ERRORS } = require('../electron/companion-config.cjs');

/** safeStorage 替身：base64 往返（仅测逻辑，不证明真实 DPAPI/Keychain 行为）。 */
function stubSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => {
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('not ours');
      return text.slice(4);
    },
  };
}

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'companion-config.json');
}

const CREDENTIAL = 'denia3.' + crypto.randomBytes(32).toString('base64url');

test('save encrypts the credential and never stores plaintext', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionConfigStore({ filePath, safeStorage: stubSafeStorage() });
  const view = store.save({ baseURL: 'http://127.0.0.1:6196', credential: CREDENTIAL, enabled: true });
  assert.equal(view.enabled, true);
  assert.equal(view.hasCredential, true);
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.ok(!raw.includes(CREDENTIAL), 'plaintext credential never on disk');
  assert.ok(!raw.includes('denia3.'), 'no token-shaped text on disk');
  const connection = store.getConnection();
  assert.equal(connection.credential, CREDENTIAL);
  assert.equal(connection.baseURL, 'http://127.0.0.1:6196');
});

test('changing baseURL without a new credential is a rebind rejection', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionConfigStore({ filePath, safeStorage: stubSafeStorage() });
  store.save({ baseURL: 'http://127.0.0.1:6196', credential: CREDENTIAL });
  assert.throws(() => store.save({ baseURL: 'http://127.0.0.1:7100' }), (error) => error.message === SAFE_ERRORS.rebind);
});

test('a corrupt config file is never silently overwritten', (t) => {
  const filePath = tempFile(t);
  fs.writeFileSync(filePath, '{"version":2}', 'utf8');
  const store = createCompanionConfigStore({ filePath, safeStorage: stubSafeStorage() });
  assert.throws(() => store.getPublic(), (error) => error.message === SAFE_ERRORS.corrupt);
  assert.throws(() => store.save({ baseURL: 'http://127.0.0.1:6196' }), (error) => error.message === SAFE_ERRORS.corrupt);
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{"version":2}', 'original bytes preserved');
});

test('v2 credentials are rejected: no legacy token reuse', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionConfigStore({ filePath, safeStorage: stubSafeStorage() });
  assert.throws(() => store.save({ baseURL: 'http://127.0.0.1:6196', credential: 'denia2.' + 'A'.repeat(43) }), TypeError);
  assert.equal(store.getPublic().hasCredential, false);
});

test('clearCredential disables and wipes the ciphertext', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionConfigStore({ filePath, safeStorage: stubSafeStorage() });
  store.save({ baseURL: 'http://127.0.0.1:6196', credential: CREDENTIAL, enabled: true });
  const view = store.save({ clearCredential: true, enabled: false });
  assert.equal(view.hasCredential, false);
  assert.equal(view.enabled, false);
  assert.equal(store.getConnection().credential, null);
});
