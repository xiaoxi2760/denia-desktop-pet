'use strict';

/**
 * Unified chat (protocol v2) configuration store.
 *
 * This is an independent store: it never reads, migrates or reuses the v1
 * pet-state credential file or its token format. Credentials are only ever
 * persisted as safeStorage ciphertext, and a credential is bound to the exact
 * binding (base URL + device + role identity) it was issued for.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 2;
const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_BASE_URL_LENGTH = 2048;
const MAX_ID_LENGTH = 256;
const MAX_AGENT_ID_LENGTH = 64;
const MAX_CREDENTIAL_LENGTH = 256;
const CREDENTIAL_PREFIX = 'denia2.';
const CREDENTIAL_BODY_LENGTH = 43;
// 43 url-safe characters after the `denia2.` prefix (32 bytes, base64url, no padding).
const CREDENTIAL_PATTERN = /^denia2\.[A-Za-z0-9_-]{43}$/;

const SAFE_ERRORS = Object.freeze({
  invalid: '统一聊天配置无效',
  corrupt: '统一聊天配置文件损坏，已停止读取和写入',
  storageUnavailable: '受保护存储不可用，未保存凭据',
  decryptFailed: '统一聊天凭据无法安全读取',
  saveFailed: '统一聊天配置无法安全保存',
  rebind: '角色或设备绑定已变更，请重新提供聊天凭据',
});

const BINDING_KEYS = Object.freeze([
  'baseURL',
  'expectedAgentId',
  'deviceId',
  'scopeId',
  'platformSubjectId',
  'presetId',
  'namespace',
]);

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

/** Identifiers are preserved exactly as provided: never trimmed, never rewritten. */
function validIdentifier(value, maxLength) {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  if (length < 1 || length > maxLength) return false;
  return value === value.trim() && !hasControlCharacters(value);
}

/**
 * v2 credential shape: `denia2.` + 43 url-safe characters.
 * The legacy v1 token shape is rejected here on purpose.
 */
function validCredential(value) {
  if (typeof value !== 'string') return false;
  if (value.length > MAX_CREDENTIAL_LENGTH) return false;
  return CREDENTIAL_PATTERN.test(value);
}

/**
 * HTTP(S) only, no user info, no query, no fragment, no control characters.
 * The plain HTTP scheme stays configurable for remote deployments; transport
 * level restrictions (no redirect, no proxy) are enforced by the client.
 * Mirrors the rules of pet-state-client.validateBaseURL, but keeps the path
 * prefix intact so the v2 endpoints can be appended to it.
 */
function validateUnifiedBaseURL(value) {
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

function bindingFingerprint(binding) {
  const values = BINDING_KEYS.map((key) => (binding[key] === undefined ? null : binding[key]));
  return crypto.createHash('sha256').update(JSON.stringify(values), 'utf8').digest('hex');
}

function isEncryptionAvailable(safeStorage) {
  try {
    return typeof safeStorage?.isEncryptionAvailable === 'function'
      && safeStorage.isEncryptionAvailable() === true;
  } catch {
    return false;
  }
}

function createUnifiedChatConfigStore({ filePath, safeStorage, fsImpl = fs } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError(SAFE_ERRORS.invalid);

  const emptyConfig = () => ({
    version: VERSION,
    enabled: false,
    baseURL: null,
    expectedAgentId: null,
    deviceId: null,
    scopeId: null,
    platformSubjectId: null,
    presetId: null,
    namespace: null,
    credentialCiphertext: null,
    bindingFingerprint: bindingFingerprint({}),
  });

  function validateStoredConfig(value) {
    if (!isPlainObject(value)) throw new Error(SAFE_ERRORS.corrupt);
    const allowed = [
      'version', 'enabled', 'baseURL', 'expectedAgentId', 'deviceId', 'scopeId',
      'platformSubjectId', 'presetId', 'namespace', 'credentialCiphertext', 'bindingFingerprint',
    ];
    if (Object.keys(value).length !== allowed.length || allowed.some((key) => !hasOwn(value, key))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (value.version !== VERSION || typeof value.enabled !== 'boolean') throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.baseURL === null || (typeof value.baseURL === 'string' && validateUnifiedBaseURL(value.baseURL)))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (!(value.expectedAgentId === null || validIdentifier(value.expectedAgentId, MAX_AGENT_ID_LENGTH))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    for (const key of ['deviceId', 'scopeId', 'platformSubjectId', 'presetId', 'namespace']) {
      if (!(value[key] === null || validIdentifier(value[key], MAX_ID_LENGTH))) throw new Error(SAFE_ERRORS.corrupt);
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
    if (typeof value.bindingFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(value.bindingFingerprint)) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    const binding = {};
    for (const key of BINDING_KEYS) binding[key] = value[key];
    if (bindingFingerprint(binding) !== value.bindingFingerprint) throw new Error(SAFE_ERRORS.corrupt);
    if (value.enabled) {
      const complete = BINDING_KEYS.every((key) => typeof value[key] === 'string' && value[key].length > 0)
        && value.credentialCiphertext !== null;
      if (!complete) throw new Error(SAFE_ERRORS.corrupt);
    }
    return {
      version: VERSION,
      enabled: value.enabled,
      baseURL: value.baseURL,
      expectedAgentId: value.expectedAgentId,
      deviceId: value.deviceId,
      scopeId: value.scopeId,
      platformSubjectId: value.platformSubjectId,
      presetId: value.presetId,
      namespace: value.namespace,
      credentialCiphertext: value.credentialCiphertext,
      bindingFingerprint: value.bindingFingerprint,
    };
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
      expectedAgentId: config.expectedAgentId,
      deviceId: config.deviceId,
      scopeId: config.scopeId,
      platformSubjectId: config.platformSubjectId,
      presetId: config.presetId,
      namespace: config.namespace,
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
    return {
      version: VERSION,
      enabled: stored.enabled,
      baseURL: stored.baseURL,
      expectedAgentId: stored.expectedAgentId,
      deviceId: stored.deviceId,
      scopeId: stored.scopeId,
      platformSubjectId: stored.platformSubjectId,
      presetId: stored.presetId,
      namespace: stored.namespace,
      credential,
    };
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

  function resolveField(input, key, currentValue, validate) {
    if (!hasOwn(input, key)) return currentValue;
    const value = input[key];
    if (value === null) return null;
    if (typeof value !== 'string') throw new TypeError(SAFE_ERRORS.invalid);
    if (!validate(value)) throw new TypeError(SAFE_ERRORS.invalid);
    return value;
  }

  function save(input) {
    if (!isPlainObject(input)) throw new TypeError(SAFE_ERRORS.invalid);
    const allowedInput = new Set([...BINDING_KEYS, 'enabled', 'credential', 'clearCredential']);
    if (Object.keys(input).some((key) => !allowedInput.has(key))) throw new TypeError(SAFE_ERRORS.invalid);
    // A corrupt file is never silently replaced: this throws before any write.
    const current = readStoredConfig();

    if (hasOwn(input, 'enabled') && typeof input.enabled !== 'boolean') throw new TypeError(SAFE_ERRORS.invalid);
    if (hasOwn(input, 'clearCredential') && typeof input.clearCredential !== 'boolean') {
      throw new TypeError(SAFE_ERRORS.invalid);
    }
    const wantsClear = input.clearCredential === true;
    const hasNewCredential = hasOwn(input, 'credential')
      && input.credential !== null && input.credential !== undefined && input.credential !== '';
    if (wantsClear && hasNewCredential) throw new TypeError(SAFE_ERRORS.invalid);

    const baseURL = resolveField(input, 'baseURL', current.baseURL, (value) => Boolean(validateUnifiedBaseURL(value)));
    const expectedAgentId = resolveField(input, 'expectedAgentId', current.expectedAgentId, (value) => validIdentifier(value, MAX_AGENT_ID_LENGTH));
    const deviceId = resolveField(input, 'deviceId', current.deviceId, (value) => validIdentifier(value, MAX_ID_LENGTH));
    const scopeId = resolveField(input, 'scopeId', current.scopeId, (value) => validIdentifier(value, MAX_ID_LENGTH));
    const platformSubjectId = resolveField(input, 'platformSubjectId', current.platformSubjectId, (value) => validIdentifier(value, MAX_ID_LENGTH));
    const presetId = resolveField(input, 'presetId', current.presetId, (value) => validIdentifier(value, MAX_ID_LENGTH));
    const namespace = resolveField(input, 'namespace', current.namespace, (value) => validIdentifier(value, MAX_ID_LENGTH));

    const nextBinding = {
      baseURL, expectedAgentId, deviceId, scopeId, platformSubjectId, presetId, namespace,
    };
    const currentBinding = {};
    for (const key of BINDING_KEYS) currentBinding[key] = current[key];
    const bindingChanged = bindingFingerprint(nextBinding) !== bindingFingerprint(currentBinding);

    let credentialCiphertext;
    if (wantsClear) {
      credentialCiphertext = null;
    } else if (hasNewCredential) {
      if (!validCredential(input.credential)) throw new TypeError(SAFE_ERRORS.invalid);
      credentialCiphertext = encryptCredential(input.credential);
    } else if (bindingChanged) {
      // The stored ciphertext belongs to another binding and must never migrate.
      throw new TypeError(SAFE_ERRORS.rebind);
    } else {
      credentialCiphertext = current.credentialCiphertext;
    }

    const complete = BINDING_KEYS.every((key) => typeof nextBinding[key] === 'string' && nextBinding[key].length > 0)
      && credentialCiphertext !== null;
    const requestedEnabled = hasOwn(input, 'enabled') ? input.enabled : current.enabled;
    if (requestedEnabled && credentialCiphertext !== null && !isEncryptionAvailable(safeStorage)) {
      throw new Error(SAFE_ERRORS.storageUnavailable);
    }
    const enabled = requestedEnabled === true && complete;

    const next = {
      version: VERSION,
      enabled,
      baseURL,
      expectedAgentId,
      deviceId,
      scopeId,
      platformSubjectId,
      presetId,
      namespace,
      credentialCiphertext,
      bindingFingerprint: bindingFingerprint(nextBinding),
    };
    atomicWrite(next);
    return publicView(next);
  }

  return { getPublic, getConnection, save };
}

module.exports = {
  createUnifiedChatConfigStore,
  validateUnifiedBaseURL,
  CREDENTIAL_PREFIX,
  CREDENTIAL_PATTERN,
};
