'use strict';
/* 持久待查回回合账本：重启恢复、按**绑定键**隔离、坏文件不覆盖。
   2026-10-30 返工：记录按 sha256([地址, 凭据指纹]) 隔离，不再只按 baseURL。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createCompanionPendingTurnStore } = require('../electron/companion-journal.cjs');
const { credentialFingerprint, pendingTurnKey } = require('../electron/companion-config.cjs');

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'companion-pending.json');
}

const BASE = 'http://127.0.0.1:6196';
const OTHER_BASE = 'http://127.0.0.1:7100';
const CREDENTIAL = 'denia3.' + crypto.randomBytes(32).toString('base64url');
const FINGERPRINT = credentialFingerprint(CREDENTIAL);
const OTHER_FINGERPRINT = credentialFingerprint('denia3.' + crypto.randomBytes(32).toString('base64url'));
const KEY = pendingTurnKey(BASE, FINGERPRINT);
const OTHER_KEY = pendingTurnKey(OTHER_BASE, OTHER_FINGERPRINT);
const MESSAGE = '未完成回合的受保护记录不可用，请保留原文件并检查。';

function record(overrides = {}) {
  return {
    key: KEY,
    baseURL: BASE,
    bindingFingerprint: FINGERPRINT,
    requestId: 'req_restart01',
    text: '今晚讲个故事',
    ...overrides,
  };
}

test('save then load survives across store instances (restart recovery)', (t) => {
  const filePath = tempFile(t);
  const first = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  first.save(record());
  const second = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  const loaded = second.load(KEY);
  assert.deepEqual(loaded, record());
});

test('clear removes the record; other entries survive', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  store.save(record({ requestId: 'req_clear0001', text: '在吗' }));
  store.save({
    key: OTHER_KEY, baseURL: OTHER_BASE, bindingFingerprint: OTHER_FINGERPRINT,
    requestId: 'req_clear0002', text: '在吗',
  });
  store.clear(KEY);
  assert.equal(store.load(KEY), null);
  assert.equal(store.load(OTHER_KEY).requestId, 'req_clear0002');
});

test('the same baseURL with a different credential fingerprint is a different binding', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  const reboundKey = pendingTurnKey(BASE, OTHER_FINGERPRINT);
  store.save(record({ requestId: 'req_bind00001', text: '角色A的原文' }));
  store.save({
    key: reboundKey, baseURL: BASE, bindingFingerprint: OTHER_FINGERPRINT,
    requestId: 'req_bind00002', text: '角色B的原文',
  });
  assert.equal(store.load(KEY).text, '角色A的原文');
  assert.equal(store.load(reboundKey).text, '角色B的原文', '换凭据后是另一条记录');
});

test('ciphertext on disk never contains the pending text or the credential', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  store.save(record({ requestId: 'req_cipher001', text: '不想被人看见的秘密' }));
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.ok(!raw.includes('不想被人看见的秘密'));
  assert.ok(!raw.includes('req_cipher001'));
  assert.ok(!raw.includes(CREDENTIAL), '明文凭据绝不落盘');
  assert.ok(!raw.includes('denia3.'), '连凭据前缀都不出现');
});

test('a record whose key does not match its base and fingerprint is rejected', (t) => {
  const filePath = tempFile(t);
  const store = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  assert.throws(() => store.save(record({ key: pendingTurnKey(BASE, OTHER_FINGERPRINT) })),
    (error) => error.message === MESSAGE);
});

test('a corrupt journal refuses save and keeps the original file', (t) => {
  const filePath = tempFile(t);
  fs.writeFileSync(filePath, '{"version":9,"payloadCiphertext":null}', 'utf8');
  const store = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  assert.throws(() => store.load(KEY), (error) => error.message === MESSAGE);
  assert.throws(() => store.save(record()), (error) => error.message === MESSAGE);
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{"version":9,"payloadCiphertext":null}');
});
