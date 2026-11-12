'use strict';
/* B2 回归（2026-10-30 返工）：
 *   同一服务地址换凭据（= 换角色）后，新角色**不得**恢复/重发上一绑定的正文；
 *   同一凭据重连时仍按**原 request_id** 查回，不重复执行。
 *   磁盘账本与内存账本两条路径都要覆盖。
 * 全部用合成凭据 / 合成 fetch，不联网、不读用户真实配置。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createCompanionClient } = require('../electron/companion-client.cjs');
const { createCompanionPendingTurnStore } = require('../electron/companion-journal.cjs');
const { credentialFingerprint, pendingTurnKey } = require('../electron/companion-config.cjs');

const BASE = 'http://127.0.0.1:6196';
const CREDENTIAL_A = 'denia3.' + crypto.randomBytes(32).toString('base64url');
const CREDENTIAL_B = 'denia3.' + crypto.randomBytes(32).toString('base64url');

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

function jsonResponse(status, payload) {
  return new Response(JSON.stringify({ protocol_version: 3, ...payload }), {
    status, headers: { 'content-type': 'application/json' },
  });
}

/** 合成 v3 服务端：POST 记一条并回 running；GET 按 request_id 回 completed。 */
function syntheticServer(log) {
  const known = new Map();
  return async (url, options) => {
    if (options.method === 'GET') {
      const requestId = decodeURIComponent(url.split('/').pop());
      log.push({ method: 'GET', url, requestId });
      if (!known.has(requestId)) return jsonResponse(404, { ok: false, error_code: 'not_found' });
      return jsonResponse(200, {
        ok: true, request_id: requestId, turn_id: 'turn_synth001', status: 'completed',
        character_id: 'char_synthetic', conversation_id: 'conv_synthetic',
        validated_reply: '合成回答', validation: 'accepted', degraded: false, error_code: '',
      });
    }
    const body = JSON.parse(options.body);
    log.push({ method: 'POST', url, body });
    known.set(body.request_id, body.text);
    return jsonResponse(202, {
      ok: true, request_id: body.request_id, turn_id: 'turn_synth001', status: 'running',
      character_id: 'char_synthetic', conversation_id: 'conv_synthetic',
      validated_reply: '', validation: '', degraded: false, error_code: '',
    });
  };
}

function tempJournal(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-binding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'companion-pending.json');
  return { filePath, store: createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() }) };
}

function posts(log) { return log.filter((item) => item.method === 'POST'); }
function gets(log) { return log.filter((item) => item.method === 'GET'); }

test('B2: a new credential at the same address never resumes the previous binding (memory pending)', async () => {
  const log = [];
  const fetchImpl = syntheticServer(log);
  const clientA = createCompanionClient({ fetchImpl, requestIdFactory: () => 'req_synth_a001' });
  const clientB = createCompanionClient({ fetchImpl, requestIdFactory: () => 'req_synth_b001' });

  clientA.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  const first = await clientA.send('角色A的原文');
  assert.equal(first.kind, 'pending');
  assert.equal(clientA.getState().pendingRequestId, 'req_synth_a001');

  // 同一地址换凭据 = 换角色：新绑定读不到旧绑定的待恢复回合。
  clientB.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_B });
  assert.equal(clientB.getState().pendingRequestId, null, '新角色看不到旧角色的待恢复回合');
  const resumed = await clientB.resume();
  assert.equal(resumed.ok, false);
  assert.equal(resumed.kind, 'idle', '新角色没有可查回的回合');
  assert.deepEqual(posts(log).map((item) => item.body.text), ['角色A的原文'], '新角色没有重发旧正文');
  assert.equal(gets(log).length, 0, '新角色没有替旧角色查回');

  // 新角色自己发，只发自己的话。
  const own = await clientB.send('角色B自己的话');
  assert.equal(own.kind, 'pending');
  assert.deepEqual(posts(log).map((item) => item.body.text), ['角色A的原文', '角色B自己的话']);
  assert.deepEqual(posts(log).map((item) => item.body.request_id), ['req_synth_a001', 'req_synth_b001']);

  // 原 A 重新连上：仍按原 request_id 查回，不重复执行。
  clientA.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  assert.equal(clientA.getState().pendingRequestId, 'req_synth_a001', 'A 自己的待恢复回合还在');
  const back = await clientA.resume();
  assert.equal(back.ok, true);
  assert.equal(back.text, '合成回答');
  assert.equal(back.requestId, 'req_synth_a001');
  const requery = gets(log);
  assert.equal(requery.length, 1);
  assert.equal(requery[0].requestId, 'req_synth_a001', '按原 request_id 查回');
  assert.equal(posts(log).length, 2, '查回成功后没有再发一次 POST');
});

test('B2: the same rule holds for the on-disk journal', async (t) => {
  const { filePath, store } = tempJournal(t);
  const log = [];
  const fetchImpl = syntheticServer(log);
  const clientA = createCompanionClient({ fetchImpl, pendingStore: store, requestIdFactory: () => 'req_synth_a002' });
  const clientB = createCompanionClient({ fetchImpl, pendingStore: store, requestIdFactory: () => 'req_synth_b002' });

  clientA.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  const first = await clientA.send('角色A的磁盘原文');
  assert.equal(first.kind, 'pending');
  assert.ok(fs.existsSync(filePath), '待恢复回合已经落盘');

  // 账本里只有不可逆指纹，没有明文凭据。
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.ok(!raw.includes(CREDENTIAL_A), '明文凭据绝不落盘');
  assert.ok(!raw.includes('denia3.'), '连凭据前缀都不出现');
  const decrypted = JSON.parse(stubSafeStorage().decryptString(
    Buffer.from(JSON.parse(raw).payloadCiphertext, 'base64'),
  ));
  assert.equal(decrypted.length, 1);
  assert.equal(decrypted[0].bindingFingerprint, credentialFingerprint(CREDENTIAL_A));
  assert.equal(decrypted[0].key, pendingTurnKey(BASE, credentialFingerprint(CREDENTIAL_A)));
  assert.ok(!decrypted[0].credential, '记录里没有凭据字段');

  clientB.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_B });
  assert.equal(clientB.getState().pendingRequestId, null, '新角色读不到旧角色的记录');
  const resumed = await clientB.resume();
  assert.equal(resumed.kind, 'idle');
  assert.deepEqual(posts(log).map((item) => item.body.text), ['角色A的磁盘原文']);

  // 原 A 重连（换一个 store 实例模拟重启）：按原 request_id 查回。
  const reloaded = createCompanionPendingTurnStore({ filePath, safeStorage: stubSafeStorage() });
  const clientA2 = createCompanionClient({ fetchImpl, pendingStore: reloaded, requestIdFactory: () => 'req_synth_a003' });
  clientA2.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  assert.equal(clientA2.getState().pendingRequestId, 'req_synth_a002');
  const back = await clientA2.resume();
  assert.equal(back.ok, true);
  assert.equal(back.requestId, 'req_synth_a002');
  const requery = gets(log);
  assert.equal(requery.length, 1);
  assert.equal(requery[0].requestId, 'req_synth_a002', '按原 request_id 查回');
  assert.equal(posts(log).length, 1, '没有重复执行');
});

test('B2: a pending record whose binding fingerprint does not match is discarded, not reused', async () => {
  const log = [];
  const fetchImpl = syntheticServer(log);
  let cleared = 0;
  const foreignFingerprint = credentialFingerprint(CREDENTIAL_B);
  const store = {
    load: () => ({
      key: pendingTurnKey(BASE, foreignFingerprint),
      baseURL: BASE,
      bindingFingerprint: foreignFingerprint,
      requestId: 'req_synth_x001',
      text: '别的角色的原文',
    }),
    save: () => {},
    clear: () => { cleared += 1; },
  };
  const client = createCompanionClient({ fetchImpl, pendingStore: store });
  client.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  assert.equal(client.getState().pendingRequestId, null, '指纹不符的记录不被沿用');
  const resumed = await client.resume();
  assert.equal(resumed.kind, 'idle');
  assert.equal(log.length, 0, '没有发出任何请求');
  assert.equal(cleared, 1, '不可用的记录被丢弃');
});

test('B2: the credential itself never appears in a client error or state', async () => {
  const log = [];
  const fetchImpl = syntheticServer(log);
  const client = createCompanionClient({ fetchImpl, requestIdFactory: () => 'req_synth_a004' });
  client.configure({ enabled: true, baseURL: BASE, credential: CREDENTIAL_A });
  const failed = await client.send('');
  assert.equal(failed.ok, false);
  assert.ok(!JSON.stringify(failed).includes(CREDENTIAL_A));
  assert.ok(!JSON.stringify(client.getState()).includes(CREDENTIAL_A));
});
