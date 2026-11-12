'use strict';

/**
 * 陪伴设备协议 v3 的持久待查回回合账本（PC 工作副本）。
 *
 * 发出 chat 请求前先落一条记录；进程崩溃 / 断网 / 重启后凭记录以**原 request_id**
 * 查回，绝不生成新请求逃避 uncertain。密文用 safeStorage；文件损坏时拒绝读写，
 * 保留原文件等人工处理。
 *
 * 2026-10-30 返工（B2）：记录按**绑定键**隔离，不再按 baseURL 隔离。
 * 绑定键 = sha256([绑定地址, 凭据指纹])，记录里同时存凭据指纹：
 * - 同一服务地址重新配对（换角色）→ 键变了 → 读不到上一角色的正文；
 * - 同一凭据重连 → 键不变 → 仍按原 request_id 查回；
 * - 账本里只出现不可逆指纹，**绝不出现明文凭据**。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pendingTurnKey } = require('./companion-config.cjs');

const MESSAGE = '未完成回合的受保护记录不可用，请保留原文件并检查。';
const KEY_PATTERN = /^[0-9a-f]{64}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

function createCompanionPendingTurnStore({ filePath, safeStorage, fsImpl = fs } = {}) {
  if (!path.isAbsolute(filePath)) throw new Error(MESSAGE);
  const encryptionReady = () => {
    try { return safeStorage?.isEncryptionAvailable() === true; } catch { return false; }
  };
  function validate(value) {
    if (!value || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'baseURL,bindingFingerprint,key,requestId,text'
      || typeof value.baseURL !== 'string' || !value.baseURL
      || !FINGERPRINT_PATTERN.test(String(value.bindingFingerprint))
      || !KEY_PATTERN.test(String(value.key))
      || typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(value.requestId)
      || typeof value.text !== 'string' || !value.text.trim() || [...value.text].length > 4000) {
      throw new Error(MESSAGE);
    }
    // 键必须与（地址, 指纹）自洽：防止被改写的记录顶掉另一个绑定的记录。
    if (pendingTurnKey(value.baseURL, value.bindingFingerprint) !== value.key) throw new Error(MESSAGE);
    return { ...value };
  }
  function records() {
    let raw;
    try {
      const stat = fsImpl.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error(MESSAGE);
      raw = fsImpl.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw new Error(MESSAGE);
    }
    try {
      const envelope = JSON.parse(raw);
      if (!envelope || Object.keys(envelope).sort().join(',') !== 'payloadCiphertext,version' || envelope.version !== 1) throw new Error(MESSAGE);
      if (envelope.payloadCiphertext === null) return [];
      if (!encryptionReady() || typeof envelope.payloadCiphertext !== 'string') throw new Error(MESSAGE);
      const bytes = Buffer.from(envelope.payloadCiphertext, 'base64');
      if (!bytes.length || bytes.toString('base64') !== envelope.payloadCiphertext) throw new Error(MESSAGE);
      const values = JSON.parse(safeStorage.decryptString(bytes));
      if (!Array.isArray(values) || values.length > 16) throw new Error(MESSAGE);
      const checked = values.map(validate);
      if (new Set(checked.map((value) => value.key)).size !== checked.length) throw new Error(MESSAGE);
      return checked;
    } catch (error) {
      if (error instanceof Error && error.message === MESSAGE) throw error;
      throw new Error(MESSAGE);
    }
  }
  function write(record, clearKey) {
    // 先读后写：损坏或解不开的账本绝不被覆盖。
    const previous = records();
    const value = record === null ? null : validate(record);
    const targetKey = value ? value.key : clearKey;
    const values = previous.filter((item) => item.key !== targetKey);
    if (value) values.push(value);
    if (values.length > 16) throw new Error(MESSAGE);
    let payloadCiphertext = null;
    try {
      if (values.length) {
        if (!encryptionReady()) throw new Error(MESSAGE);
        payloadCiphertext = Buffer.from(safeStorage.encryptString(JSON.stringify(values))).toString('base64');
        if (!payloadCiphertext) throw new Error(MESSAGE);
      }
      const raw = JSON.stringify({ version: 1, payloadCiphertext }) + '\n';
      if (Buffer.byteLength(raw) > 65536) throw new Error(MESSAGE);
      fsImpl.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const temp = path.join(path.dirname(filePath), '.' + path.basename(filePath) + '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
      let created = false;
      try {
        fsImpl.writeFileSync(temp, raw, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        created = true;
        const fd = fsImpl.openSync(temp, 'r+');
        try { fsImpl.fsyncSync(fd); } finally { fsImpl.closeSync(fd); }
        fsImpl.renameSync(temp, filePath);
        created = false;
      } finally {
        if (created) { try { fsImpl.unlinkSync(temp); } catch { /* preserve original */ } }
      }
    } catch (error) {
      if (error instanceof Error && error.message === MESSAGE) throw error;
      throw new Error(MESSAGE);
    }
  }
  return {
    load: (key) => records().find((value) => value.key === key) || null,
    save: write,
    clear: (key) => write(null, key),
  };
}

module.exports = { createCompanionPendingTurnStore };
