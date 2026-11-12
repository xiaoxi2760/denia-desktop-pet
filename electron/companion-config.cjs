'use strict';

/**
 * 陪伴设备协议 v3（contracts/companion-v3）配置存储（PC 工作副本）。
 *
 * 独立存储：从不读取、迁移或复用 v1（pet-state）/ v2（unified-chat）的凭据文件
 * 或令牌格式。凭据只以 safeStorage 密文落盘，并绑定到它签发时对应的那一个
 * baseURL —— 客户端不能自报实例/角色/主体，这些全部由服务端绑定。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 3;
const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_BASE_URL_LENGTH = 2048;
const MAX_CREDENTIAL_LENGTH = 256;
// `denia3.` + 43 url-safe 字符（32 字节 base64url，无填充）。
const CREDENTIAL_PREFIX = 'denia3.';
const CREDENTIAL_PATTERN = /^denia3\.[A-Za-z0-9_-]{43}$/;

const SAFE_ERRORS = Object.freeze({
  invalid: '陪伴设备配置无效',
  corrupt: '陪伴设备配置文件损坏，已停止读取和写入',
  storageUnavailable: '受保护存储不可用，未保存凭据',
  decryptFailed: '陪伴设备凭据无法安全读取',
  saveFailed: '陪伴设备配置无法安全保存',
  rebind: '服务地址已变更，请重新提供设备凭据（新地址需要重新配对）',
});

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function hasControlCharacters(value) {
  return /[\u0000-\u001F\u007F-\u009F]/.test(value);
}

/**
 * HTTP(S) only、无用户信息、无 query、无 fragment、无控制字符。
 * 与 v2 客户端同一套传输约束：禁止重定向、禁止携带凭据跨源。
 */
function validateCompanionBaseURL(value) {
  if (typeof value !== 'string') return null;
  if (value.length < 1 || value.length > MAX_BASE_URL_LENGTH) return null;
  if (value !== value.trim()) return null;
  if (/[?#]/.test(value)) return null;
  if (hasControlCharacters(value)) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!parsed.hostname || parsed.origin === 'null') return null;
  return { baseURL: value };
}

function validCredential(value) {
  if (typeof value !== 'string') return false;
  if (value.length > MAX_CREDENTIAL_LENGTH) return false;
  return CREDENTIAL_PATTERN.test(value);
}

function connectionFingerprint(baseURL) {
  return crypto.createHash('sha256').update(JSON.stringify([baseURL]), 'utf8').digest('hex');
}

/**
 * 凭据的**不可逆**指纹：sha256(credential) 的十六进制。
 *
 * 只用于绑定隔离（同一地址换凭据 = 换角色 = 换绑定），**绝不落明文凭据**，
 * 也不可反推回凭据本身（凭据本身有 256 位熵）。
 */
function credentialFingerprint(credential) {
  return crypto.createHash('sha256').update(String(credential ?? ''), 'utf8').digest('hex');
}

/**
 * 待查回回合的隔离键 = sha256([绑定地址, 凭据指纹])。
 *
 * 2026-10-30 返工：旧版只用 baseURL 做键，同一服务地址重新配对（换角色）后，
 * 新角色会读回上一角色的待恢复正文，并用**新凭据**把**旧正文**发给服务端。
 * 键里含凭据指纹后：换凭据 → 新键 → 读不到上一绑定的记录；同一凭据重连 → 同键 →
 * 仍按原 request_id 查回，不重复执行。
 */
function pendingTurnKey(baseURL, bindingFingerprint) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([String(baseURL ?? ''), String(bindingFingerprint ?? '')]), 'utf8')
    .digest('hex');
}

function isEncryptionAvailable(safeStorage) {
  try {
    return typeof safeStorage?.isEncryptionAvailable === 'function'
      && safeStorage.isEncryptionAvailable() === true;
  } catch {
    return false;
  }
}

function createCompanionConfigStore({ filePath, safeStorage, fsImpl = fs } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError(SAFE_ERRORS.invalid);

  const emptyConfig = () => ({
    version: VERSION,
    enabled: false,
    baseURL: null,
    credentialCiphertext: null,
    connectionFingerprint: connectionFingerprint(null),
  });

  function validateStoredConfig(value) {
    if (!isPlainObject(value)) throw new Error(SAFE_ERRORS.corrupt);
    const allowed = ['version', 'enabled', 'baseURL', 'credentialCiphertext', 'connectionFingerprint'];
    if (Object.keys(value).length !== allowed.length || allowed.some((key) => !hasOwn(value, key))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (value.version !== VERSION || typeof value.enabled !== 'boolean') throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.baseURL === null || (typeof value.baseURL === 'string' && validateCompanionBaseURL(value.baseURL)))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (!(value.credentialCiphertext === null || typeof value.credentialCiphertext === 'string')) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (value.credentialCiphertext !== null) {
      const decoded = Buffer.from(value.credentialCiphertext, 'base64');
      if (decoded.length === 0 || decoded.toString('base64') !== value.credentialCiphertext) {
        throw new Error(SAFE_ERRORS.corrupt);
      }
    }
    if (typeof value.connectionFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(value.connectionFingerprint)) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (connectionFingerprint(value.baseURL) !== value.connectionFingerprint) throw new Error(SAFE_ERRORS.corrupt);
    if (value.enabled && !(typeof value.baseURL === 'string' && value.baseURL.length > 0 && value.credentialCiphertext !== null)) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    return { ...value };
  }

  function readStoredConfig() {
    let exists;
    try {
      exists = fsImpl.existsSync(filePath);
    } catch {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (!exists) return emptyConfig();
    let parsed;
    try {
      const fd = fsImpl.openSync(filePath, 'r');
      let contents;
      try {
        const stat = fsImpl.fstatSync(fd);
        if (!Number.isSafeInteger(stat.size) || stat.size > MAX_CONFIG_BYTES) throw new Error(SAFE_ERRORS.corrupt);
        const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
          const count = fsImpl.readSync(fd, buffer, length, buffer.length - length, null);
          if (count === 0) break;
          length += count;
        }
        if (length > MAX_CONFIG_BYTES) throw new Error(SAFE_ERRORS.corrupt);
        contents = buffer.subarray(0, length).toString('utf8');
      } finally {
        fsImpl.closeSync(fd);
      }
      parsed = JSON.parse(contents);
    } catch {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    return validateStoredConfig(parsed);
  }

  function publicView(config) {
    return {
      version: VERSION,
      enabled: config.enabled,
      baseURL: config.baseURL,
      hasCredential: config.credentialCiphertext !== null,
    };
  }

  function getPublic() {
    return publicView(readStoredConfig());
  }

  function getConnection() {
    const stored = readStoredConfig();
    let credential = null;
    if (stored.credentialCiphertext !== null) {
      if (!isEncryptionAvailable(safeStorage) || typeof safeStorage.decryptString !== 'function') {
        throw new Error(SAFE_ERRORS.storageUnavailable);
      }
      let decrypted;
      try {
        decrypted = safeStorage.decryptString(Buffer.from(stored.credentialCiphertext, 'base64'));
      } catch {
        throw new Error(SAFE_ERRORS.decryptFailed);
      }
      if (!validCredential(decrypted)) throw new Error(SAFE_ERRORS.decryptFailed);
      credential = decrypted;
    }
    return { version: VERSION, enabled: stored.enabled, baseURL: stored.baseURL, credential };
  }

  function encryptCredential(credential) {
    if (!isEncryptionAvailable(safeStorage) || typeof safeStorage.encryptString !== 'function') {
      throw new Error(SAFE_ERRORS.storageUnavailable);
    }
    let encrypted;
    try {
      encrypted = safeStorage.encryptString(credential);
    } catch {
      throw new Error(SAFE_ERRORS.storageUnavailable);
    }
    if (!Buffer.isBuffer(encrypted) && !(encrypted instanceof Uint8Array)) {
      throw new Error(SAFE_ERRORS.storageUnavailable);
    }
    const ciphertext = Buffer.from(encrypted).toString('base64');
    if (!ciphertext) throw new Error(SAFE_ERRORS.storageUnavailable);
    return ciphertext;
  }

  function atomicWrite(config) {
    const directory = path.dirname(filePath);
    const basename = path.basename(filePath);
    const temporaryPath = path.join(directory, `.${basename}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`);
    let created = false;
    try {
      fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const contents = `${JSON.stringify(config, null, 2)}\n`;
      if (Buffer.byteLength(contents, 'utf8') > MAX_CONFIG_BYTES) throw new Error(SAFE_ERRORS.saveFailed);
      fsImpl.writeFileSync(temporaryPath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      created = true;
      const fd = fsImpl.openSync(temporaryPath, 'r+');
      try { fsImpl.fsyncSync(fd); } finally { fsImpl.closeSync(fd); }
      fsImpl.renameSync(temporaryPath, filePath);
      created = false;
    } catch {
      if (created) {
        try { fsImpl.unlinkSync(temporaryPath); } catch { /* preserve the existing config */ }
      }
      throw new Error(SAFE_ERRORS.saveFailed);
    }
  }

  function save(input) {
    if (!isPlainObject(input)) throw new TypeError(SAFE_ERRORS.invalid);
    const allowedInput = new Set(['baseURL', 'enabled', 'credential', 'clearCredential']);
    if (Object.keys(input).some((key) => !allowedInput.has(key))) throw new TypeError(SAFE_ERRORS.invalid);
    // 损坏的配置文件绝不静默覆盖：写盘前先读，读失败直接抛。
    const current = readStoredConfig();

    if (hasOwn(input, 'enabled') && typeof input.enabled !== 'boolean') throw new TypeError(SAFE_ERRORS.invalid);
    if (hasOwn(input, 'clearCredential') && typeof input.clearCredential !== 'boolean') {
      throw new TypeError(SAFE_ERRORS.invalid);
    }
    const wantsClear = input.clearCredential === true;
    const hasNewCredential = hasOwn(input, 'credential')
      && input.credential !== null && input.credential !== undefined && input.credential !== '';
    if (wantsClear && hasNewCredential) throw new TypeError(SAFE_ERRORS.invalid);

    const baseURL = hasOwn(input, 'baseURL')
      ? (input.baseURL === null ? null : (validateCompanionBaseURL(input.baseURL) ? input.baseURL : (() => { throw new TypeError(SAFE_ERRORS.invalid); })()))
      : current.baseURL;
    const connectionChanged = connectionFingerprint(baseURL) !== connectionFingerprint(current.baseURL);

    let credentialCiphertext;
    if (wantsClear) {
      credentialCiphertext = null;
    } else if (hasNewCredential) {
      if (!validCredential(input.credential)) throw new TypeError(SAFE_ERRORS.invalid);
      credentialCiphertext = encryptCredential(input.credential);
    } else if (connectionChanged) {
      // 旧密文属于另一个服务地址，绝不迁移到新地址名下。
      throw new TypeError(SAFE_ERRORS.rebind);
    } else {
      credentialCiphertext = current.credentialCiphertext;
    }

    const complete = typeof baseURL === 'string' && baseURL.length > 0 && credentialCiphertext !== null;
    const requestedEnabled = hasOwn(input, 'enabled') ? input.enabled : current.enabled;
    if (requestedEnabled && credentialCiphertext !== null && !isEncryptionAvailable(safeStorage)) {
      throw new Error(SAFE_ERRORS.storageUnavailable);
    }
    const enabled = requestedEnabled === true && complete;

    const next = {
      version: VERSION,
      enabled,
      baseURL,
      credentialCiphertext,
      connectionFingerprint: connectionFingerprint(baseURL),
    };
    atomicWrite(next);
    return publicView(next);
  }

  return { getPublic, getConnection, save, SAFE_ERRORS };
}

module.exports = {
  createCompanionConfigStore,
  validateCompanionBaseURL,
  CREDENTIAL_PREFIX,
  CREDENTIAL_PATTERN,
  SAFE_ERRORS,
  connectionFingerprint,
  credentialFingerprint,
  pendingTurnKey,
};
