'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createPetStateConfigStore } = require('../electron/pet-state-config.cjs');

const temporaryRoots = new Set();

test.afterEach(() => {
  for (const root of temporaryRoots) {
    fs.rmSync(root, { recursive: true, force: true });
    temporaryRoots.delete(root);
  }
});

function makeDirectory() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-state-config-test-'));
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
  return createPetStateConfigStore({ filePath, safeStorage });
}

function fullSettings(extra = {}) {
  return {
    enabled: true,
    baseURL: 'https://example.invalid/forward/prefix/',
    expectedAgentId: 'yaya',
    deviceId: 'device-yaya',
    credential: 'fixture-secret-yaya',
    ...extra,
  };
}

test('stores credentials only as protected ciphertext and exposes separate public/connection views', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'yaya', 'pet-state.json');
  const store = makeStore(filePath);
  assert.deepEqual(store.getPublic(), {
    enabled: false, baseURL: null, expectedAgentId: null, deviceId: null, hasCredential: false,
  });

  const saved = store.save(fullSettings());
  assert.deepEqual(saved, {
    enabled: true,
    baseURL: 'https://example.invalid/forward/prefix/',
    expectedAgentId: 'yaya',
    deviceId: 'device-yaya',
    hasCredential: true,
  });
  const fileContents = fs.readFileSync(filePath, 'utf8');
  assert.equal(fileContents.includes('fixture-secret-yaya'), false);
  assert.equal(fileContents.includes('credentialCiphertext'), true);
  assert.deepEqual(store.getConnection(), {
    enabled: true,
    baseURL: 'https://example.invalid/forward/prefix/',
    expectedAgentId: 'yaya',
    deviceId: 'device-yaya',
    credential: 'fixture-secret-yaya',
  });
  assert.equal(Object.hasOwn(store.getPublic(), 'credential'), false);
});

test('empty credential retains the existing value; explicit clear removes it and disables sync', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  const store = makeStore(filePath);
  store.save(fullSettings());
  const retained = store.save({ enabled: true, credential: '' });
  assert.equal(retained.enabled, true);
  assert.equal(store.getConnection().credential, 'fixture-secret-yaya');

  const cleared = store.save({ enabled: true, clearCredential: true });
  assert.equal(cleared.enabled, false);
  assert.equal(cleared.hasCredential, false);
  assert.equal(store.getConnection().credential, null);
});

test('enabled is saved only when URL, role, device, and a protected credential are all present', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  let encryptCalls = 0;
  const storage = fakeSafeStorage();
  const originalEncrypt = storage.encryptString;
  storage.encryptString = (value) => { encryptCalls += 1; return originalEncrypt(value); };
  const store = makeStore(filePath, storage);
  const result = store.save({ enabled: true, baseURL: 'https://example.invalid', expectedAgentId: 'yaya', deviceId: 'device-yaya' });
  assert.equal(result.enabled, false);
  assert.equal(result.hasCredential, false);
  assert.equal(encryptCalls, 0);
  assert.equal(store.getConnection().credential, null);
});

test('unavailable protected storage refuses plaintext credentials and reports a safe error', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  const unavailable = makeStore(filePath, fakeSafeStorage({ available: false }));
  assert.throws(() => unavailable.save(fullSettings()), /受保护存储不可用/);
  assert.equal(fs.existsSync(filePath), false);

  const protectedStore = makeStore(filePath);
  protectedStore.save(fullSettings());
  const noDecryptStore = makeStore(filePath, fakeSafeStorage({ available: false }));
  assert.equal(noDecryptStore.getPublic().hasCredential, true);
  assert.throws(() => noDecryptStore.getConnection(), /受保护存储不可用/);
  assert.throws(() => noDecryptStore.save({ enabled: true, baseURL: 'https://other.invalid' }), /受保护存储不可用/);
});

test('bad storage fails closed and save never overwrites the original bytes', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  fs.writeFileSync(filePath, '{ definitely not json }', 'utf8');
  const before = fs.readFileSync(filePath);
  const store = makeStore(filePath);
  assert.throws(() => store.getPublic(), /配置文件损坏/);
  assert.throws(() => store.getConnection(), /配置文件损坏/);
  assert.throws(() => store.save(fullSettings()), /配置文件损坏/);
  assert.deepEqual(fs.readFileSync(filePath), before);
});

test('oversized config fails closed without reading or replacing an unbounded file', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  const original = Buffer.alloc(64 * 1024 + 1, 0x61);
  fs.writeFileSync(filePath, original);
  const store = makeStore(filePath);
  assert.throws(() => store.getPublic(), /配置文件损坏/);
  assert.throws(() => store.save(fullSettings()), /配置文件损坏/);
  assert.deepEqual(fs.readFileSync(filePath), original);
});

test('each role has an isolated file and cannot read the other role credential', () => {
  const root = makeDirectory();
  const yaya = makeStore(path.join(root, 'yaya', 'pet-state.json'));
  const aimisi = makeStore(path.join(root, 'aimisi', 'pet-state.json'));
  yaya.save(fullSettings());
  aimisi.save(fullSettings({ expectedAgentId: 'aimisi', deviceId: 'device-aimisi', credential: 'fixture-secret-aimisi' }));
  assert.equal(yaya.getConnection().credential, 'fixture-secret-yaya');
  assert.equal(aimisi.getConnection().credential, 'fixture-secret-aimisi');
  assert.equal(yaya.getConnection().deviceId, 'device-yaya');
  assert.equal(aimisi.getConnection().deviceId, 'device-aimisi');
  assert.equal(fs.readFileSync(path.join(root, 'yaya', 'pet-state.json'), 'utf8').includes('fixture-secret-aimisi'), false);
});

test('validates URL, identifiers, credential length, and control characters', () => {
  const root = makeDirectory();
  const store = makeStore(path.join(root, 'pet-state.json'));
  for (const settings of [
    fullSettings({ baseURL: 'https://user:pass@example.invalid' }),
    fullSettings({ baseURL: 'https://example.invalid/?token=bad' }),
    fullSettings({ expectedAgentId: ' yaya' }),
    fullSettings({ deviceId: 'device\nother' }),
    fullSettings({ credential: 'token with spaces' }),
    fullSettings({ credential: 'x'.repeat(4097) }),
  ]) assert.throws(() => store.save(settings), /状态同步配置无效/);
  assert.equal(fs.existsSync(path.join(root, 'pet-state.json')), false);
});

test('storage decryption and encryption failures stay short and do not expose exception detail', () => {
  const root = makeDirectory();
  const filePath = path.join(root, 'pet-state.json');
  const store = makeStore(filePath);
  store.save(fullSettings());
  const broken = {
    isEncryptionAvailable: () => true,
    decryptString: () => { throw new Error('fixture-secret-yaya'); },
    encryptString: () => { throw new Error('fixture-secret-yaya'); },
  };
  const brokenStore = makeStore(filePath, broken);
  assert.throws(() => brokenStore.getConnection(), (error) => {
    assert.equal(error.message, '状态同步凭据无法安全读取');
    assert.equal(error.message.includes('fixture-secret-yaya'), false);
    return true;
  });
  assert.throws(() => brokenStore.save({ credential: 'new-secret' }), /状态同步配置无法安全保存|受保护存储不可用/);
});

