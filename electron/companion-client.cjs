'use strict';

/**
 * 陪伴设备协议 v3 客户端（PC 工作副本，contracts/companion-v3/README.md）。
 *
 * 相对已下线的 v2 统一聊天客户端的关键差异（协议边界，不是换皮）：
 * - configure 只收 baseURL + 凭据：客户端**不能**自报实例/角色/主体/权限，
 *   这些由服务端凭据绑定构造，capabilities 里回显仅用于展示；
 * - status 集合 accepted/running/completed/failed/uncertain；
 * - failed / uncertain 都走 HTTP 409；uncertain 必须以**原 request_id** 查回，
 *   本客户端绝不生成新请求重发同一文本；
 * - 未验收能力（voice/streaming/media）恒为 false，按 false 处理，不探测。
 */

const crypto = require('node:crypto');
const {
  validateCompanionBaseURL,
  CREDENTIAL_PATTERN,
  credentialFingerprint,
  pendingTurnKey,
} = require('./companion-config.cjs');

const MAX_BYTES = 65536;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;
const SAFE_ID = /^[A-Za-z0-9_:.-]{1,256}$/;
const STATUSES = Object.freeze(['accepted', 'running', 'completed', 'failed', 'uncertain']);
const MESSAGES = {
  invalid: '陪伴聊天请求无效', disabled: '请先启用并保存陪伴设备配对', busy: '请先查回上一回合',
  timeout: '等待超时，请查回原回合', network: '聊天服务暂时无法连接', auth: '设备授权被拒绝，请重新配对设备凭据',
  forbidden: '当前设备无权使用该聊天能力', server: '聊天服务暂不可用，凭据已保留',
  protocol: '聊天服务返回的数据不兼容', identity: '设备绑定不匹配',
  failed: '聊天回合未能完成', uncertain: '该回合状态待管理员确认，暂不能继续发送', idle: '没有待恢复的聊天回合',
  storage: '未完成回合的受保护记录不可用，请保留原文件并检查', rateLimit: '请求较频繁，请稍后查回',
  cancelled: '连接已切换，这次响应已作废', capability: '当前设备不支持该聊天能力', conflict: '原请求需要查回或管理员检查',
};
class ChatError extends Error { constructor(kind) { super(MESSAGES[kind] || MESSAGES.protocol); this.kind = kind; } }
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const textValid = (value, max) => typeof value === 'string' && !!value.trim() && [...value].length <= max
  && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(value)
  && (typeof value.isWellFormed !== 'function' || value.isWellFormed());

function createCompanionClient({
  fetchImpl = globalThis.fetch,
  requestIdFactory = () => `req_${crypto.randomBytes(16).toString('hex')}`,
  requestTimeoutMs = 55000,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
  pendingStore = null,
} = {}) {
  let connection = null, key = null, generation = 0, pending = null, capabilitiesCache = null, lastError = null, blocked = false, busy = false;
  const controllers = new Set();
  const memory = new Map();

  function check(epoch) { if (epoch !== generation) throw new ChatError('cancelled'); }
  function requireConnection() { if (!connection?.enabled) throw new ChatError('disabled'); return connection; }
  function getState() {
    return {
      configured: !!connection, enabled: connection?.enabled === true,
      baseURL: connection?.baseURL || null, hasCredential: !!connection?.credential,
      pendingRequestId: pending?.requestId || null,
      blocked, capabilities: capabilitiesCache ? { ...capabilitiesCache } : null,
      lastError: lastError ? { ...lastError } : null,
    };
  }
  function cancel() { generation++; for (const ctl of controllers) ctl.abort(); controllers.clear(); busy = false; }
  function configure(next) {
    cancel(); connection = null; pending = null; key = null; capabilitiesCache = null; lastError = null; blocked = false;
    if (next?.enabled === false) return { ok: true, state: getState() };
    if (!object(next) || !validateCompanionBaseURL(next.baseURL) || !CREDENTIAL_PATTERN.test(next.credential || '')) {
      throw new ChatError('invalid');
    }
    const url = new URL(next.baseURL), base = url.origin + url.pathname.replace(/\/+$/, '');
    // 绑定身份 = 地址 + 凭据指纹（不可逆）。客户端不自报角色：角色由服务端凭据绑定决定。
    const bindingFingerprint = credentialFingerprint(next.credential);
    connection = { baseURL: next.baseURL, base, credential: next.credential, bindingFingerprint, enabled: true };
    // 键里含凭据指纹：同一地址换凭据 → 新键 → 读不到上一绑定的待恢复记录。
    key = pendingTurnKey(base, bindingFingerprint);
    try {
      pending = pendingStore ? pendingStore.load(key) : memory.get(key) || null;
    } catch {
      connection = null; throw new ChatError('storage');
    }
    if (pending) {
      // 指纹对不上 → 这条记录不属于当前绑定，当作不可用丢弃，绝不静默沿用。
      if (pending.bindingFingerprint !== bindingFingerprint || pending.baseURL !== base) {
        discardPending(pending);
        pending = null;
      } else if (!REQUEST_ID.test(pending.requestId) || !textValid(pending.text, 4000)) {
        connection = null; throw new ChatError('storage');
      }
    }
    return { ok: true, state: getState() };
  }
  function disconnect() {
    cancel(); connection = null; pending = null; key = null; capabilitiesCache = null; lastError = null; blocked = false;
    return { ok: true, state: getState() };
  }
  /** 丢弃一条不属于当前绑定的待恢复记录（磁盘与内存两条路径都清）。 */
  function discardPending(record) {
    const target = record?.key || key;
    try {
      if (pendingStore) pendingStore.clear(target);
      else if (target) memory.delete(target);
    } catch { /* 清不掉也不能继续用它 */ }
  }
  function savePending(value) {
    try {
      if (pendingStore) pendingStore.save(value);
      else { if (memory.size >= 16 && !memory.has(key)) throw new Error(); memory.set(key, value); }
    } catch { throw new ChatError('storage'); }
    pending = value;
  }
  function clearPending() {
    try { if (pendingStore) pendingStore.clear(key); else memory.delete(key); } catch { throw new ChatError('storage'); }
    pending = null; blocked = false;
  }
  function failure(error, epoch = generation) {
    const kind = epoch !== generation ? 'cancelled' : (error instanceof ChatError ? error.kind : 'protocol');
    const value = { ok: false, kind, message: MESSAGES[kind] || MESSAGES.protocol };
    if (epoch === generation) { lastError = { kind, message: value.message }; value.requestId = pending?.requestId || null; }
    return value;
  }
  async function readBody(response) {
    const length = response.headers?.get?.('content-length');
    if (length !== null && length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > MAX_BYTES)) throw new ChatError('protocol');
    const type = response.headers?.get?.('content-type');
    if (type && !/^application\/json(?:\s*;|$)/i.test(type)) throw new ChatError('protocol');
    let bytes;
    if (response.body?.getReader) {
      const reader = response.body.getReader(), parts = []; let total = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_BYTES) { void reader.cancel().catch(() => {}); throw new ChatError('protocol'); }
          parts.push(value);
        }
      } finally { reader.releaseLock(); }
      bytes = Buffer.concat(parts.map((part) => Buffer.from(part)), total);
    } else {
      bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_BYTES) throw new ChatError('protocol');
    }
    let payload;
    try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new ChatError('protocol'); }
    if (!object(payload)) throw new ChatError('protocol');
    return payload;
  }
  async function request(path, { method = 'GET', body, epoch } = {}) {
    const active = requireConnection(), ctl = new AbortController(); controllers.add(ctl);
    let timer, timedOut = false;
    const abort = new Promise((_, reject) => ctl.signal.addEventListener('abort', () => reject(new ChatError(timedOut ? 'timeout' : 'cancelled')), { once: true }));
    timer = setTimeoutImpl(() => { timedOut = true; ctl.abort(); }, Math.max(10, Math.min(requestTimeoutMs, 120000)));
    const operation = (async () => {
      const options = {
        method, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal,
        headers: { accept: 'application/json', authorization: `Bearer ${active.credential}` },
      };
      if (body !== undefined) { options.headers['content-type'] = 'application/json'; options.body = JSON.stringify(body); }
      const response = await fetchImpl(active.base + path, options); check(epoch);
      if (response.redirected) throw new ChatError('protocol');
      const status = response.status;
      if (status === 401) throw new ChatError('auth');
      if (status === 403) throw new ChatError('forbidden');
      if (status === 429) throw new ChatError('rateLimit');
      if (status >= 500) throw new ChatError('server');
      const payload = await readBody(response); check(epoch);
      if (payload.protocol_version !== 3) throw new ChatError('protocol');
      return { status, payload };
    })();
    try { return await Promise.race([operation, abort]); }
    catch (error) { check(epoch); if (error instanceof ChatError) throw error; throw new ChatError(timedOut ? 'timeout' : 'network'); }
    finally { clearTimeoutImpl(timer); controllers.delete(ctl); ctl.abort(); }
  }
  async function capabilities() {
    const epoch = generation;
    try {
      const active = requireConnection();
      const { status, payload } = await request('/api/pet/v3/capabilities', { epoch });
      check(epoch);
      if (status !== 200 || payload.ok !== true || !object(payload.capabilities)) throw new ChatError('protocol');
      // 服务端回显的 device_id 必须与凭据绑定一致；scope/character 只是展示值
      //（客户端没有自报身份，也没有期望值可对）。
      if (typeof payload.device_id !== 'string' || !payload.device_id.startsWith('dv3_')) throw new ChatError('identity');
      for (const name of ['scope_id', 'character_id']) {
        if (typeof payload[name] !== 'string' || !payload[name]) throw new ChatError('identity');
      }
      const flags = payload.capabilities;
      const chat = flags.chat, turnQuery = flags.turn_query;
      if (typeof chat !== 'boolean' || typeof turnQuery !== 'boolean') throw new ChatError('protocol');
      capabilitiesCache = {
        chat, turnQuery, state: flags.state === true,
        // 未验收能力按 false 消费：voice/streaming/media 不探测、不宣传。
        voice: flags.voice === true, streaming: flags.streaming === true, media: flags.media === true,
      };
      lastError = null;
      return { ok: true, capabilities: { ...capabilitiesCache }, scopeId: payload.scope_id, characterId: payload.character_id };
    } catch (error) { return failure(error, epoch); }
  }
  function parseTurn(status, payload, requestId) {
    if (payload.error_code === 'conflict') throw new ChatError('conflict');
    if (payload.request_id !== requestId || typeof payload.turn_id !== 'string'
      || !SAFE_ID.test(payload.turn_id)) throw new ChatError('protocol');
    if (!STATUSES.includes(payload.status)) throw new ChatError('protocol');
    if (['accepted', 'running'].includes(payload.status) && status === 202 && payload.ok === true && payload.validated_reply === '') {
      return { kind: 'pending', payload };
    }
    if (['failed', 'uncertain'].includes(payload.status) && status === 409 && payload.ok === false) {
      return { kind: payload.status, payload };
    }
    if (status !== 200 || payload.status !== 'completed' || payload.ok !== true) throw new ChatError('protocol');
    // validation：协议（contracts/companion-v3/turn.schema.json）定的是 string，
    // **没有长度上限**——它随 issues 条数变化。原先按 ≤64 校验是**比协议更严**，
    // 真机服务端多报一条 issue 就会整轮被判成"协议不兼容"（R 层实机发现）。
    // 这里只做类型校验 + 宽松上限（防止响应被塞爆），不与协议冲突。
    if (!textValid(payload.validated_reply, 8000) || typeof payload.validation !== 'string'
      || payload.validation.length > 1024 || typeof payload.degraded !== 'boolean') throw new ChatError('protocol');
    return { kind: 'completed', payload };
  }
  function finish(turn) {
    if (turn.kind === 'pending') return { ok: false, kind: 'pending', message: MESSAGES.busy, requestId: pending.requestId };
    if (turn.kind === 'uncertain') { blocked = true; return { ok: false, kind: 'uncertain', message: MESSAGES.uncertain, requestId: pending.requestId }; }
    if (turn.kind === 'failed') { const requestId = pending.requestId; clearPending(); return { ok: false, kind: 'failed', message: MESSAGES.failed, requestId }; }
    const value = turn.payload; clearPending(); lastError = null;
    return { ok: true, text: value.validated_reply, turnId: value.turn_id, requestId: value.request_id, validation: value.validation, degraded: value.degraded };
  }
  async function run(epoch, queryFirst) {
    const record = pending;
    if (queryFirst) {
      const result = await request('/api/pet/v3/turns/' + encodeURIComponent(record.requestId), { epoch });
      check(epoch);
      if (result.status !== 404) return finish(parseTurn(result.status, result.payload, record.requestId));
      if (result.payload.ok !== false || result.payload.error_code !== 'not_found') throw new ChatError('protocol');
    }
    const result = await request('/api/pet/v3/chat', { method: 'POST', body: { request_id: record.requestId, text: record.text }, epoch });
    check(epoch);
    return finish(parseTurn(result.status, result.payload, record.requestId));
  }
  async function send(text) {
    const epoch = generation;
    if (busy) return failure(new ChatError('busy'), epoch);
    busy = true;
    try {
      requireConnection();
      if (!textValid(text, 4000) || Buffer.byteLength(text) > 16000) throw new ChatError('invalid');
      if (blocked) throw new ChatError('uncertain');
      if (capabilitiesCache?.chat === false) throw new ChatError('capability');
      const existing = !!pending;
      if (pending && pending.text !== text) throw new ChatError('busy');
      if (!pending) {
        const requestId = requestIdFactory();
        if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) throw new ChatError('invalid');
        // 记录带绑定指纹：换凭据后这条记录不会被新角色读到。
        savePending({
          key,
          baseURL: connection.base,
          bindingFingerprint: connection.bindingFingerprint,
          requestId,
          text,
        });
      }
      return await run(epoch, existing);
    } catch (error) { return failure(error, epoch); } finally { if (epoch === generation) busy = false; }
  }
  async function resume() {
    const epoch = generation;
    if (busy) return failure(new ChatError('busy'), epoch);
    busy = true;
    try { requireConnection(); if (!pending) throw new ChatError('idle'); return await run(epoch, true); }
    catch (error) { return failure(error, epoch); } finally { if (epoch === generation) busy = false; }
  }
  async function fetchState() {
    const epoch = generation;
    try {
      const active = requireConnection();
      if (capabilitiesCache?.state !== true) throw new ChatError('capability');
      const { status, payload } = await request('/api/pet/v3/state', { epoch });
      check(epoch);
      if (status !== 200 || payload.ok !== true) throw new ChatError('protocol');
      return { ok: true, state: payload };
    } catch (error) { return failure(error, epoch); }
  }
  return { configure, disconnect, dispose: disconnect, capabilities, send, resume, fetchState, getState };
}

module.exports = { createCompanionClient, ChatError };
