'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createUnifiedChatConfigStore } = require('../electron/unified-chat-config.cjs');

const temporaryRoots = new Set();

test.afterEach(() => {
  for (const root of temporaryRoots) {
    fs.rmSync(root, { recursive: true, force: true });
    temporaryRoots.delete(root);
  }
});

function makeDirectory() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unified-chat-config-test-'));
  temporaryRoots.add(root);
  return root;
}

function fakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable() { return available; },
    encryptString(value) { return Buffer.from(`protected:${value}`, 'utf8'); },
    decryptString(value) {
      const decoded = Buffer.from(value).toString('utf8');
      if (!decoded.startsWith('protected:')) throw new Error('bad ciphertext');
      return decoded.slice('protected:'.length);
    },
  };
}

function makeStore(filePath, safeStorage = fakeSafeStorage()) {
  return createUnifiedChatConfigStore({ filePath, safeStorage });
}

function credential(seed = 'a') {
  return `denia2.${seed.repeat(43)}`;
}

function fullBinding(extra = {}) {
  return {
    enabled: true,
    baseURL: 'https://example.invalid/forward/prefix/',
    expectedAgentId: 'yaya',
    deviceId: 'device-yaya',
    scopeId: 'scope-one',
    platformSubjectId: 'subject-one',
    presetId: 'preset-one',
    namespace: 'ns-one',
    credential: credential(),
    ...extra,
  };
}

test('persists only protected ciphertext and never exposes credentials publicly', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'nested', 'unified-chat.json');
  const store = makeStore(filePath);

  assert.deepEqual(store.getPublic(), {
    version: 2,
    enabled: false,
    baseURL: null,
    expectedAgentId: null,
    deviceId: null,
    scopeId: null,
    platformSubjectId: null,
    presetId: null,
    namespace: null,
    hasCredential: false,
  });

  const saved = store.save(fullBinding());
  assert.equal(saved.enabled, true);
  assert.equal(saved.hasCredential, true);
  assert.equal('credential' in saved, false);
  assert.equal('credentialCiphertext' in saved, false);

  const raw = fs.readFileSync(filePath, 'utf8');
  assert.equal(raw.includes(credential()), false);
  assert.equal(raw.includes('credentialCiphertext'), true);
  assert.equal(raw.includes('protected:'), false);

  const publicView = store.getPublic();
  assert.equal(JSON.stringify(publicView).includes(credential()), false);
  assert.equal(publicView.hasCredential, true);

  const connection = store.getConnection();
  assert.equal(connection.credential, credential());
  assert.equal(connection.version, 2);
  assert.equal(connection.scopeId, 'scope-one');
});

test('rejects a credential from another binding instead of migrating the old ciphertext', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath);
  store.save(fullBinding());
  const before = fs.readFileSync(filePath, 'utf8');

  assert.throws(() => store.save({ deviceId: 'device-other' }), /绑定已变更/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), before);

  assert.throws(() => store.save({ baseURL: 'https://other.invalid/' }), /绑定已变更/);
  assert.throws(() => store.save({ expectedAgentId: 'other-agent' }), /绑定已变更/);
  assert.throws(() => store.save({ scopeId: 'scope-two' }), /绑定已变更/);
  assert.throws(() => store.save({ platformSubjectId: 'subject-two' }), /绑定已变更/);
  assert.throws(() => store.save({ presetId: 'preset-two' }), /绑定已变更/);
  assert.throws(() => store.save({ namespace: 'ns-two' }), /绑定已变更/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), before);

  const rotated = store.save({ deviceId: 'device-other', credential: credential('b') });
  assert.equal(rotated.deviceId, 'device-other');
  assert.equal(rotated.hasCredential, true);
  const after = fs.readFileSync(filePath, 'utf8');
  assert.notEqual(after, before);
  assert.equal(after.includes(credential()), false);
  assert.equal(store.getConnection().credential, credential('b'));
});

test('rejects the legacy v1 token shape and non url-safe credentials', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath);

  assert.throws(() => store.save(fullBinding({ credential: 'legacy-v1-token-value' })), /配置无效/);
  assert.throws(() => store.save(fullBinding({ credential: 'denia1.' + 'a'.repeat(43) })), /配置无效/);
  assert.throws(() => store.save(fullBinding({ credential: 'denia2.' + 'a'.repeat(42) })), /配置无效/);
  assert.throws(() => store.save(fullBinding({ credential: 'denia2.' + 'a'.repeat(44) })), /配置无效/);
  assert.throws(() => store.save(fullBinding({ credential: 'denia2.' + '+'.repeat(43) })), /配置无效/);
  assert.throws(() => store.save(fullBinding({ credential: 'denia2.' + '/'.repeat(43) })), /配置无效/);
  assert.equal(store.getPublic().hasCredential, false);
});

test('preserves identifiers exactly without trimming and enforces length limits', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath);

  assert.throws(() => store.save(fullBinding({ expectedAgentId: ' agent ', deviceId: ' device ' })), /配置无效/);
  store.save(fullBinding());

  const long256 = 'x'.repeat(256);
  const long65 = 'y'.repeat(65);
  assert.equal(store.save({ deviceId: long256, credential: credential() }).deviceId, long256);
  assert.throws(() => store.save({ deviceId: 'z'.repeat(257), credential: credential() }), /配置无效/);
  assert.equal(store.save({ expectedAgentId: 'a'.repeat(64), credential: credential() }).expectedAgentId, 'a'.repeat(64));
  assert.throws(() => store.save({ expectedAgentId: long65, credential: credential() }), /配置无效/);
});

test('rejects base URLs with credentials, query strings, fragments or unsupported schemes', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath);

  assert.throws(() => store.save({ baseURL: 'https://user:pass@example.invalid/' }), /配置无效/);
  assert.throws(() => store.save({ baseURL: 'https://example.invalid/?x=1' }), /配置无效/);
  assert.throws(() => store.save({ baseURL: 'https://example.invalid/#frag' }), /配置无效/);
  assert.throws(() => store.save({ baseURL: 'ftp://example.invalid/' }), /配置无效/);
  assert.throws(() => store.save({ baseURL: 'file:///etc/passwd' }), /配置无效/);
  assert.equal(store.save({ baseURL: 'http://example.invalid/', credential: credential() }).baseURL, 'http://example.invalid/');
});

test('never downgrades to plaintext when protected storage is unavailable', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath, fakeSafeStorage({ available: false }));

  assert.throws(() => store.save(fullBinding()), /受保护存储不可用/);
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(store.getPublic().hasCredential, false);
});

test('supports clearing the credential and disabling without deleting stored data', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  const store = makeStore(filePath);
  store.save(fullBinding());

  const disabled = store.save({ enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.hasCredential, true);
  assert.equal(disabled.baseURL, 'https://example.invalid/forward/prefix/');
  assert.equal(disabled.deviceId, 'device-yaya');
  assert.equal(store.getConnection().credential, credential());

  const cleared = store.save({ clearCredential: true });
  assert.equal(cleared.hasCredential, false);
  assert.equal(cleared.enabled, false);
  assert.equal(store.getConnection().credential, null);
  assert.throws(() => store.save({ clearCredential: true, credential: credential('c') }), /配置无效/);
});

test('refuses to overwrite a corrupt configuration file', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  fs.writeFileSync(filePath, '{ this is not json', 'utf8');
  const store = makeStore(filePath);

  assert.throws(() => store.getPublic(), /损坏/);
  assert.throws(() => store.getConnection(), /损坏/);
  assert.throws(() => store.save(fullBinding()), /损坏/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{ this is not json');
});

test('refuses a configuration file that carries a foreign schema or extra fields', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'unified-chat.json');
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, enabled: false }), 'utf8');
  const store = makeStore(filePath);
  assert.throws(() => store.getPublic(), /损坏/);
});
