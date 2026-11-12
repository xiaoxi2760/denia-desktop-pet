'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateBaseURL } = require('./pet-state-client.cjs');

const VERSION = 1;
const MAX_CONFIG_BYTES = 64 * 1024;
const SAFE_ERRORS = Object.freeze({
  invalid: '状态同步配置无效',
  corrupt: '状态同步配置文件损坏，已停止读取和写入',
  storageUnavailable: '受保护存储不可用，未保存凭据',
  decryptFailed: '状态同步凭据无法安全读取',
  saveFailed: '状态同步配置无法安全保存',
});

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validIdentifier(value) {
  return typeof value === 'string' && Array.from(value).length >= 1 && Array.from(value).length <= 64
    && value.trim() === value && !/[\u0000-\u001F\u007F-\u009F]/.test(value);
}

function validCredential(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 4096 && /^[A-Za-z0-9._~+\/-]+=*$/.test(value);
}

function normalizeOptional(value, validate) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new TypeError(SAFE_ERRORS.invalid);
  const normalized = value.trim();
  if (normalized === '') return null;
  if (!validate(normalized)) throw new TypeError(SAFE_ERRORS.invalid);
  return normalized;
}

function normalizeIdentifierOptional(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value !== value.trim()) throw new TypeError(SAFE_ERRORS.invalid);
  return normalizeOptional(value, validIdentifier);
}

function isEncryptionAvailable(safeStorage) {
  try {
    return typeof safeStorage?.isEncryptionAvailable === 'function'
      && safeStorage.isEncryptionAvailable() === true;
  } catch {
    return false;
  }
}

function createPetStateConfigStore({ filePath, safeStorage, fsImpl = fs } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new TypeError(SAFE_ERRORS.invalid);

  const emptyConfig = () => ({
    version: VERSION,
    enabled: false,
    baseURL: null,
    expectedAgentId: null,
    deviceId: null,
    credentialCiphertext: null,
  });

  function validateStoredConfig(value) {
    if (!isPlainObject(value)) throw new Error(SAFE_ERRORS.corrupt);
    const allowed = ['version', 'enabled', 'baseURL', 'expectedAgentId', 'deviceId', 'credentialCiphertext'];
    if (Object.keys(value).length !== allowed.length || allowed.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    if (value.version !== VERSION || typeof value.enabled !== 'boolean') throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.baseURL === null || (typeof value.baseURL === 'string' && value.baseURL === value.baseURL.trim() && validateBaseURL(value.baseURL)))) throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.expectedAgentId === null || validIdentifier(value.expectedAgentId))) throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.deviceId === null || validIdentifier(value.deviceId))) throw new Error(SAFE_ERRORS.corrupt);
    if (!(value.credentialCiphertext === null || typeof value.credentialCiphertext === 'string')) throw new Error(SAFE_ERRORS.corrupt);
    if (value.credentialCiphertext !== null) {
      const decoded = Buffer.from(value.credentialCiphertext, 'base64');
      if (decoded.length === 0 || decoded.toString('base64') !== value.credentialCiphertext) throw new Error(SAFE_ERRORS.corrupt);
    }
    if (value.enabled && !(value.baseURL && value.expectedAgentId && value.deviceId && value.credentialCiphertext)) {
      throw new Error(SAFE_ERRORS.corrupt);
    }
    return {
      version: VERSION,
      enabled: value.enabled,
      baseURL: value.baseURL,
      expectedAgentId: value.expectedAgentId,
      deviceId: value.deviceId,
      credentialCiphertext: value.credentialCiphertext,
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
      enabled: config.enabled,
      baseURL: config.baseURL,
      expectedAgentId: config.expectedAgentId,
      deviceId: config.deviceId,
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
      try {
        credential = safeStorage.decryptString(Buffer.from(stored.credentialCiphertext, 'base64'));
      } catch {
        throw new Error(SAFE_ERRORS.decryptFailed);
      }
      if (!validCredential(credential)) throw new Error(SAFE_ERRORS.decryptFailed);
    }
    return {
      enabled: stored.enabled,
      baseURL: stored.baseURL,
      expectedAgentId: stored.expectedAgentId,
      deviceId: stored.deviceId,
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
    if (!Buffer.isBuffer(encrypted) && !(encrypted instanceof Uint8Array)) throw new Error(SAFE_ERRORS.storageUnavailable);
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
    const current = readStoredConfig();
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new TypeError(SAFE_ERRORS.invalid);
    if (input.clearCredential !== undefined && typeof input.clearCredential !== 'boolean') throw new TypeError(SAFE_ERRORS.invalid);
    if (input.clearCredential === true && input.credential !== undefined && input.credential !== null && input.credential !== '') {
      throw new TypeError(SAFE_ERRORS.invalid);
    }

    const baseURL = input.baseURL === undefined
      ? current.baseURL
      : normalizeOptional(input.baseURL, (value) => Boolean(validateBaseURL(value)));
    const expectedAgentId = input.expectedAgentId === undefined
      ? current.expectedAgentId
      : normalizeIdentifierOptional(input.expectedAgentId);
    const deviceId = input.deviceId === undefined
      ? current.deviceId
      : normalizeIdentifierOptional(input.deviceId);

    let credentialCiphertext = current.credentialCiphertext;
    if (input.clearCredential === true) {
      credentialCiphertext = null;
    } else if (input.credential !== undefined && input.credential !== null && input.credential !== '') {
      if (!validCredential(input.credential)) throw new TypeError(SAFE_ERRORS.invalid);
      credentialCiphertext = encryptCredential(input.credential);
    }

    const complete = Boolean(baseURL && expectedAgentId && deviceId && credentialCiphertext);
    const requestedEnabled = input.enabled === undefined ? current.enabled : input.enabled;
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
      credentialCiphertext,
    };
    atomicWrite(next);
    return publicView(next);
  }

  return { getPublic, getConnection, save };
}

module.exports = { createPetStateConfigStore };
