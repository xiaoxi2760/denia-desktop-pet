'use strict';

const MAX_RESPONSE_BYTES = 32 * 1024;
const MAX_TIMER_DELAY = 2_000_000_000;
const SNAPSHOT_PATH = '/api/pet/v1/snapshot';
const BACKOFF_MS = [2000, 4000, 8000, 16000, 30000, 60000];
const MOOD_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const SAFE_ERRORS = Object.freeze({
  incomplete: '状态同步配置不完整',
  invalidConfig: '状态同步配置无效',
  network: '状态同步暂时离线',
  timeout: '状态同步请求超时',
  auth: '设备凭据已失效或无权读取',
  notFound: '状态服务地址或接口不存在',
  protocol: '状态服务返回不兼容数据',
  identity: '角色或设备绑定不匹配',
  server: '状态服务暂不可用',
  rateLimit: '状态同步请求受限',
});

class ProtocolFailure extends Error {
  constructor(kind = 'protocol') {
    super(kind);
    this.kind = kind;
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isIntegerInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function validCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseDate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = '', zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (!validCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
  if (zone !== 'Z') {
    const [, offsetHourText, offsetMinuteText] = /[+-](\d{2}):(\d{2})$/.exec(zone) || [];
    const offsetHour = Number(offsetHourText);
    const offsetMinute = Number(offsetMinuteText);
    if (offsetHour > 23 || offsetMinute > 59) return null;
  }
  const milliseconds = Number((fraction + '000').slice(0, 3));
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  // Date.parse accepts some non-calendar-normalized forms on some runtimes.
  const localParts = [year, month, day, hour, minute, second, milliseconds];
  if (localParts.some((part) => !Number.isFinite(part))) return null;
  return parsed;
}

function parseCalendarDate(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return Boolean(match && validCalendarDate(Number(match[1]), Number(match[2]), Number(match[3])));
}

function safeText(value, min, max, allowEmpty = false) {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  if (length > max) return false;
  if (!allowEmpty && length < min) return false;
  return !/[\u0000-\u001F\u007F-\u009F]/.test(value);
}

function parseJSONBytes(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ProtocolFailure();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProtocolFailure();
  }
}

function timezoneIsValid(timezone) {
  if (!safeText(timezone, 1, 64)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function zonedParts(epochMs, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs));
  const values = Object.create(null);
  for (const part of parts) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  return {
    year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute), second: Number(values.second),
  };
}

function dateInTimezone(epochMs, timezone) {
  try {
    const part = zonedParts(epochMs, timezone);
    return `${String(part.year).padStart(4, '0')}-${String(part.month).padStart(2, '0')}-${String(part.day).padStart(2, '0')}`;
  } catch {
    return null;
  }
}

function nextMidnightEpoch(epochMs, timezone) {
  try {
    const parts = zonedParts(epochMs, timezone);
    const nextDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
    const desired = Date.UTC(nextDay.getUTCFullYear(), nextDay.getUTCMonth(), nextDay.getUTCDate());
    let guess = desired;
    for (let i = 0; i < 4; i += 1) {
      const actual = zonedParts(guess, timezone);
      const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
      const delta = actualAsUtc - desired;
      if (delta === 0) return guess;
      guess -= delta;
    }
    return guess > epochMs ? guess : null;
  } catch {
    return null;
  }
}

function sameOrigin(candidate, expected) {
  try {
    return new URL(candidate).origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

function validateBaseURL(value) {
  if (!safeText(value, 1, 2048) || /[?#]/.test(value)) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!parsed.hostname || parsed.origin === 'null') return null;
  const pathname = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${pathname}${SNAPSHOT_PATH}`;
  parsed.search = '';
  parsed.hash = '';
  return { baseURL: value, snapshotURL: parsed.href };
}

function validIdentifier(value) {
  return safeText(value, 1, 64) && value.trim() === value;
}

function validCredential(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 4096 && /^[A-Za-z0-9._~+\/-]+=*$/.test(value);
}

function sanitizeActivity(value, expectedStatus) {
  if (value === null) return null;
  if (!isPlainObject(value)) throw new ProtocolFailure();
  const required = ['id', 'title', 'location', 'start_at', 'end_at', 'status'];
  if (required.some((key) => !hasOwn(value, key))) throw new ProtocolFailure();
  if (!safeText(value.id, 1, 128) || !safeText(value.title, 1, 60)) throw new ProtocolFailure();
  if (!(value.location === null || safeText(value.location, 0, 60, true))) throw new ProtocolFailure();
  if (value.status !== expectedStatus) throw new ProtocolFailure();
  const startMs = parseDate(value.start_at);
  const endMs = parseDate(value.end_at);
  if (startMs === null || endMs === null || startMs >= endMs) throw new ProtocolFailure();
  return {
    id: value.id,
    title: value.title,
    location: value.location === '' ? null : value.location,
    start_at: value.start_at,
    end_at: value.end_at,
    status: expectedStatus,
    _startMs: startMs,
    _endMs: endMs,
  };
}

function sanitizeSnapshot(raw, expectedAgentId, expectedDeviceId) {
  if (!isPlainObject(raw)) throw new ProtocolFailure();
  const required = [
    'schema_version', 'agent_id', 'device_id', 'server_time', 'timezone',
    'ttl_seconds', 'valid_until', 'refresh_after_seconds', 'life', 'mood', 'presentation',
  ];
  if (required.some((key) => !hasOwn(raw, key))) throw new ProtocolFailure();
  if (raw.schema_version !== 1) throw new ProtocolFailure();
  if (!validIdentifier(raw.agent_id) || !validIdentifier(raw.device_id)) throw new ProtocolFailure();
  if (raw.agent_id !== expectedAgentId || raw.device_id !== expectedDeviceId) {
    throw new ProtocolFailure('identity');
  }
  const serverMs = parseDate(raw.server_time);
  const validUntilMs = parseDate(raw.valid_until);
  if (serverMs === null || validUntilMs === null) throw new ProtocolFailure();
  if (!timezoneIsValid(raw.timezone)) throw new ProtocolFailure();
  if (!isIntegerInRange(raw.ttl_seconds, 1, 60) || !isIntegerInRange(raw.refresh_after_seconds, 1, 60)) throw new ProtocolFailure();
  if (validUntilMs !== serverMs + raw.ttl_seconds * 1000) throw new ProtocolFailure();

  if (!isPlainObject(raw.life)) throw new ProtocolFailure();
  const life = raw.life;
  if (!['enabled', 'status', 'date', 'revision', 'current', 'next'].every((key) => hasOwn(life, key))) throw new ProtocolFailure();
  if (typeof life.enabled !== 'boolean' || !['ready', 'planning', 'empty', 'disabled', 'unavailable'].includes(life.status)) throw new ProtocolFailure();
  if (!(life.date === null || parseCalendarDate(life.date))) throw new ProtocolFailure();
  if (!(life.revision === null || isIntegerInRange(life.revision, 0, Number.MAX_SAFE_INTEGER))) throw new ProtocolFailure();
  const serviceDate = dateInTimezone(serverMs, raw.timezone);
  if (life.date !== null && life.date !== serviceDate) throw new ProtocolFailure();
  const current = sanitizeActivity(life.current, 'current');
  const next = sanitizeActivity(life.next, 'planned');
  if (life.enabled === false) {
    if (life.status !== 'disabled' || current !== null || next !== null) throw new ProtocolFailure();
  } else if (life.status === 'disabled') {
    throw new ProtocolFailure();
  }
  if (life.status === 'unavailable') {
    if (life.revision !== null || current !== null || next !== null) throw new ProtocolFailure();
  }
  if (life.status === 'empty' || life.status === 'planning' || life.status === 'disabled') {
    if (current !== null || next !== null) throw new ProtocolFailure();
  }
  if (current !== null && !(current._startMs <= serverMs && serverMs < current._endMs)) throw new ProtocolFailure();
  if (next !== null && !(serverMs < next._startMs)) throw new ProtocolFailure();
  if (current !== null && next !== null && current._endMs > next._startMs) throw new ProtocolFailure();

  if (!isPlainObject(raw.mood)) throw new ProtocolFailure();
  const mood = raw.mood;
  if (!['status', 'word', 'observed_at', 'valid_until'].every((key) => hasOwn(mood, key))) throw new ProtocolFailure();
  if (!['fresh', 'stale', 'empty', 'disabled', 'unavailable'].includes(mood.status)) throw new ProtocolFailure();
  const observedMs = mood.observed_at === null ? null : parseDate(mood.observed_at);
  const moodUntilMs = mood.valid_until === null ? null : parseDate(mood.valid_until);
  if (mood.observed_at !== null && observedMs === null) throw new ProtocolFailure();
  if (mood.valid_until !== null && moodUntilMs === null) throw new ProtocolFailure();
  if (!(mood.word === null || safeText(mood.word, 0, 60, true))) throw new ProtocolFailure();
  if (mood.status === 'fresh') {
    if (typeof mood.word !== 'string' || mood.word.trim().length === 0 || observedMs === null || moodUntilMs === null) throw new ProtocolFailure();
    if (observedMs > serverMs || moodUntilMs !== observedMs + MOOD_MAX_AGE_MS || serverMs >= moodUntilMs) throw new ProtocolFailure();
  } else if (mood.status === 'stale') {
    if (mood.word !== null || ((observedMs === null) !== (moodUntilMs === null))) throw new ProtocolFailure();
    if (observedMs !== null && (observedMs > serverMs || moodUntilMs !== observedMs + MOOD_MAX_AGE_MS || moodUntilMs > serverMs)) throw new ProtocolFailure();
  } else if (mood.word !== null || observedMs !== null || moodUntilMs !== null) {
    throw new ProtocolFailure();
  }

  if (!isPlainObject(raw.presentation) || !['neutral', 'happy'].includes(raw.presentation.expression)) throw new ProtocolFailure();

  return {
    snapshot: {
      schema_version: 1,
      agent_id: raw.agent_id,
      device_id: raw.device_id,
      server_time: raw.server_time,
      timezone: raw.timezone,
      ttl_seconds: raw.ttl_seconds,
      valid_until: raw.valid_until,
      refresh_after_seconds: raw.refresh_after_seconds,
      life: {
        enabled: life.enabled,
        status: life.status,
        date: life.date,
        revision: life.revision,
        current: current && { id: current.id, title: current.title, location: current.location, start_at: current.start_at, end_at: current.end_at, status: current.status },
        next: next && { id: next.id, title: next.title, location: next.location, start_at: next.start_at, end_at: next.end_at, status: next.status },
      },
      mood: {
        status: mood.status,
        word: mood.status === 'fresh' ? mood.word : null,
        observed_at: mood.observed_at,
        valid_until: mood.valid_until,
      },
      presentation: { expression: 'neutral' },
    },
    serverMs,
    validUntilMs,
    moodUntilMs,
    currentEndMs: current?._endMs ?? null,
    nextStartMs: next?._startMs ?? null,
  };
}

async function readResponseBytes(response) {
  const contentLength = response.headers?.get?.('content-length');
  if (contentLength !== null && contentLength !== undefined && contentLength !== '') {
    if (!/^\d+$/.test(String(contentLength)) || Number(contentLength) > MAX_RESPONSE_BYTES) {
      await discardResponseBody(response);
      throw new ProtocolFailure();
    }
  }

  const reader = response.body?.getReader?.();
  if (reader) {
    const chunks = [];
    let total = 0;
    let failed = false;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        const chunk = item.value instanceof Uint8Array ? item.value : new Uint8Array(item.value);
        total += chunk.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          failed = true;
          try { await reader.cancel(); } catch { /* ignore cancellation details */ }
          throw new ProtocolFailure();
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof ProtocolFailure) throw error;
      throw error;
    } finally {
      if (!failed) {
        try { reader.releaseLock?.(); } catch { /* ignore mock stream details */ }
      }
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }

  if (typeof response.arrayBuffer === 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new ProtocolFailure();
    return bytes;
  }
  if (typeof response.text === 'function') {
    const text = await response.text();
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new ProtocolFailure();
    return bytes;
  }
  throw new ProtocolFailure();
}

async function discardResponseBody(response) {
  try { await response?.body?.cancel?.(); } catch { /* discard without inspecting server output */ }
}

function retryAfterMilliseconds(response, wallNow) {
  const value = response.headers?.get?.('retry-after');
  if (value === null || value === undefined || value === '') return null;
  const seconds = /^\s*(\d+(?:\.\d+)?)\s*$/.exec(String(value));
  if (seconds) return Math.max(0, Number(seconds[1]) * 1000);
  const retryAt = Date.parse(String(value));
  if (!Number.isFinite(retryAt)) return null;
  const responseDate = Date.parse(String(response.headers?.get?.('date') || ''));
  const base = Number.isFinite(responseDate) ? responseDate : wallNow;
  return Math.max(0, retryAt - base);
}

function defer() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function createPetStateClient({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  monotonicNow = () => globalThis.performance?.now?.() ?? Number(process.hrtime.bigint()) / 1e6,
  setTimeoutImpl = globalThis.setTimeout.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout.bind(globalThis),
  onState = null,
  requestTimeoutMs = 8000,
  random = Math.random,
} = {}) {
  let config = { enabled: false, baseURL: null, snapshotURL: null, expectedAgentId: null, deviceId: null, credential: null };
  let disposed = false;
  let active = false;
  let pollingStopped = false;
  let failureCount = 0;
  let generation = 0;
  let inFlight = null;
  let queuedRequest = null;
  let timer = null;
  let freshnessTimer = null;
  let timerToken = 0;
  let freshnessTimerToken = 0;
  let retryNotBeforeMono = null;
  let lastMonotonicValue = -Infinity;
  let estimatedClock = null;
  let snapshotRecord = null;
  let lastSuccessAt = null;
  let stats = { requests: 0, inFlight: 0, maxInFlight: 0 };
  let state = {
    connection: 'disabled', snapshot: null, lastSuccessAt: null, stale: false,
    activityStale: false, estimatedServerTime: null, error: null, pollingStopped: false,
  };

  const readNow = () => {
    const value = Number(now());
    return Number.isFinite(value) ? value : Date.now();
  };
  const readMono = () => {
    const value = Number(monotonicNow());
    if (!Number.isFinite(value)) return lastMonotonicValue === -Infinity ? 0 : lastMonotonicValue;
    lastMonotonicValue = Math.max(lastMonotonicValue, value);
    return lastMonotonicValue;
  };

  function estimatedEpoch() {
    if (!estimatedClock) return null;
    const delta = Math.max(0, readMono() - estimatedClock.anchorMono);
    return Math.max(estimatedClock.minimumEpoch, estimatedClock.anchorEpoch + delta);
  }

  function cloneSnapshot(record) {
    if (!record) return null;
    const source = record.snapshot;
    const copy = {
      schema_version: source.schema_version,
      agent_id: source.agent_id,
      device_id: source.device_id,
      server_time: source.server_time,
      timezone: source.timezone,
      ttl_seconds: source.ttl_seconds,
      valid_until: source.valid_until,
      refresh_after_seconds: source.refresh_after_seconds,
      life: {
        enabled: source.life.enabled,
        status: source.life.status,
        date: source.life.date,
        revision: source.life.revision,
        current: source.life.current && { ...source.life.current },
        next: source.life.next && { ...source.life.next },
      },
      mood: { ...source.mood },
      presentation: { ...source.presentation },
    };
    const currentTime = estimatedEpoch();
    if (currentTime !== null && record.moodUntilMs !== null && currentTime >= record.moodUntilMs) {
      copy.mood.status = 'stale';
      copy.mood.word = null;
    }
    return copy;
  }

  function computeState() {
    const currentTime = estimatedEpoch();
    const stale = Boolean(snapshotRecord && currentTime !== null && currentTime >= snapshotRecord.validUntilMs);
    let activityStale = false;
    if (snapshotRecord && currentTime !== null) {
      const { snapshot, currentEndMs, nextStartMs } = snapshotRecord;
      activityStale = (currentEndMs !== null && currentTime >= currentEndMs)
        || (nextStartMs !== null && currentTime >= nextStartMs)
        || !snapshot.life.date
        || dateInTimezone(currentTime, snapshot.timezone) !== snapshot.life.date;
    }
    const epoch = estimatedEpoch();
    return {
      connection: state.connection,
      snapshot: cloneSnapshot(snapshotRecord),
      lastSuccessAt,
      stale,
      activityStale,
      estimatedServerTime: epoch === null ? null : new Date(epoch).toISOString(),
      error: state.error,
      pollingStopped,
      stats: { requests: stats.requests, inFlight: stats.inFlight, maxInFlight: stats.maxInFlight },
    };
  }

  function getState() {
    return computeState();
  }

  function emit() {
    state = { ...state };
    if (typeof onState === 'function') {
      try { onState(getState()); } catch { /* consumer errors must not break polling */ }
    }
  }

  function clearTimer() {
    timerToken += 1;
    if (timer !== null) {
      try { clearTimeoutImpl(timer); } catch { /* timer may already have fired */ }
      timer = null;
    }
  }

  function clearFreshnessTimer() {
    freshnessTimerToken += 1;
    if (freshnessTimer !== null) {
      try { clearTimeoutImpl(freshnessTimer); } catch { /* timer may already have fired */ }
      freshnessTimer = null;
    }
  }

  function scheduleInSlot(which, delayMs, callback) {
    const isFreshness = which === 'freshness';
    if (isFreshness) clearFreshnessTimer();
    else clearTimer();
    const token = isFreshness ? freshnessTimerToken : timerToken;
    const delay = Math.max(0, Number(delayMs) || 0);
    const deadline = readMono() + delay;
    const arm = () => {
      if (token !== (isFreshness ? freshnessTimerToken : timerToken)) return;
      const remaining = Math.max(0, deadline - readMono());
      const chunk = Math.min(remaining, MAX_TIMER_DELAY);
      const handle = setTimeoutImpl(() => {
        if (token !== (isFreshness ? freshnessTimerToken : timerToken)) return;
        if (isFreshness) freshnessTimer = null;
        else timer = null;
        if (readMono() + 0.5 < deadline) arm();
        else callback();
      }, chunk);
      if (token === (isFreshness ? freshnessTimerToken : timerToken)) {
        if (isFreshness) freshnessTimer = handle;
        else timer = handle;
      } else {
        try { clearTimeoutImpl(handle); } catch { /* cancelled while arming */ }
      }
    };
    arm();
  }

  function scheduleDelay(delayMs, callback) {
    scheduleInSlot('poll', delayMs, callback);
  }

  function cancelInFlight() {
    if (!inFlight) return;
    inFlight.abandoned = true;
    try { inFlight.controller?.abort(); } catch { /* keep the in-flight slot until settlement */ }
    if (inFlight.timeoutTimer !== null) {
      try { clearTimeoutImpl(inFlight.timeoutTimer); } catch { /* ignore stale timeout */ }
      inFlight.timeoutTimer = null;
    }
    if (!inFlight.viewResolved) {
      inFlight.viewResolved = true;
      inFlight.deferred.resolve(getState());
    }
  }

  function resolveQueuedAfterFlight() {
    if (!queuedRequest) return;
    const queued = queuedRequest;
    queuedRequest = null;
    if (disposed || !active || pollingStopped || !config.enabled || queued.generation !== generation) {
      queued.resolve(getState());
      return;
    }
    startRequest(queued.kind).then(queued.resolve, () => queued.resolve(getState()));
  }

  function queueBehindOldRequest(kind) {
    if (queuedRequest && queuedRequest.generation === generation) return queuedRequest.promise;
    if (queuedRequest) queuedRequest.resolve(getState());
    const deferred = defer();
    queuedRequest = { generation, kind, promise: deferred.promise, resolve: deferred.resolve };
    return deferred.promise;
  }

  function nextBackoff() {
    const base = BACKOFF_MS[Math.min(failureCount, BACKOFF_MS.length - 1)];
    failureCount += 1;
    const randomValue = Number(random());
    const variance = Number.isFinite(randomValue) ? Math.max(0, Math.min(1, randomValue)) : 0.5;
    return Math.max(1000, Math.round(base * (0.8 + variance * 0.4)));
  }

  function scheduleRetry(delayMs, respectRetryAfter = false) {
    if (!active || pollingStopped || disposed || !config.enabled) return;
    if (inFlight) return;
    if (queuedRequest && queuedRequest.generation === generation) return;
    retryNotBeforeMono = respectRetryAfter ? readMono() + delayMs : null;
    scheduleDelay(delayMs, () => {
      if (!active || pollingStopped || disposed) return;
      retryNotBeforeMono = null;
      emit();
      requestOnce('retry');
    });
  }

  function scheduleNextSnapshotPoll(record) {
    if (!active || pollingStopped || disposed || !config.enabled) return;
    const epoch = estimatedEpoch();
    if (epoch === null) return;
    const candidates = [record.snapshot.refresh_after_seconds * 1000];
    for (const boundary of [record.validUntilMs, record.currentEndMs, record.nextStartMs, record.moodUntilMs]) {
      if (boundary !== null && boundary > epoch) candidates.push(boundary - epoch);
    }
    const midnight = nextMidnightEpoch(epoch, record.snapshot.timezone);
    if (midnight !== null && midnight > epoch) candidates.push(midnight - epoch);
    const delay = Math.min(...candidates);
    scheduleDelay(delay, () => {
      if (!active || pollingStopped || disposed) return;
      // Notify consumers at the exact expiry/boundary before waiting on the network.
      emit();
      requestOnce('poll');
    });
  }

  function scheduleFreshnessNotification(record) {
    clearFreshnessTimer();
    if (!record || snapshotRecord !== record || disposed) return;
    const epoch = estimatedEpoch();
    if (epoch === null) return;
    const candidates = [];
    for (const boundary of [record.validUntilMs, record.moodUntilMs, record.currentEndMs, record.nextStartMs]) {
      if (boundary !== null && boundary > epoch) candidates.push(boundary - epoch);
    }
    if (record.snapshot.life.date && dateInTimezone(epoch, record.snapshot.timezone) === record.snapshot.life.date) {
      const midnight = nextMidnightEpoch(epoch, record.snapshot.timezone);
      if (midnight !== null && midnight > epoch) candidates.push(midnight - epoch);
    }
    if (candidates.length === 0) return;
    const delay = Math.min(...candidates);
    scheduleInSlot('freshness', delay, () => {
      if (disposed || snapshotRecord !== record) return;
      emit();
      scheduleFreshnessNotification(record);
    });
  }

  function activeGeneration(record) {
    return !disposed && !record.abandoned && record.generation === generation && active && config.enabled;
  }

  function clearSnapshot() {
    clearFreshnessTimer();
    snapshotRecord = null;
    estimatedClock = null;
    lastSuccessAt = null;
    state = { ...state, snapshot: null, lastSuccessAt: null, stale: false, activityStale: false, estimatedServerTime: null };
  }

  function fail(record, type, details = {}) {
    if (!activeGeneration(record)) return;
    clearTimer();
    if (type === 'auth') {
      clearSnapshot();
      active = true;
      pollingStopped = true;
      state = { ...state, connection: 'auth_required', error: SAFE_ERRORS.auth };
      record.retryDelay = null;
    } else if (type === 'identity') {
      clearSnapshot();
      pollingStopped = true;
      state = { ...state, connection: 'protocol_error', error: SAFE_ERRORS.identity };
      record.retryDelay = null;
    } else if (type === 'protocol' || type === 'notFound') {
      pollingStopped = true;
      state = { ...state, connection: 'protocol_error', error: type === 'notFound' ? SAFE_ERRORS.notFound : SAFE_ERRORS.protocol };
      record.retryDelay = null;
    } else if (type === 'rateLimit') {
      state = { ...state, connection: 'offline', error: SAFE_ERRORS.rateLimit };
      record.retryDelay = details.retryAfterMs ?? nextBackoff();
      record.respectRetryAfter = details.retryAfterMs !== null && details.retryAfterMs !== undefined;
    } else if (type === 'server') {
      state = { ...state, connection: 'offline', error: SAFE_ERRORS.server };
      record.retryDelay = nextBackoff();
    } else if (type === 'timeout') {
      state = { ...state, connection: 'offline', error: SAFE_ERRORS.timeout };
      record.retryDelay = nextBackoff();
    } else {
      state = { ...state, connection: 'offline', error: SAFE_ERRORS.network };
      record.retryDelay = nextBackoff();
    }
    emit();
  }

  async function performRequest(record) {
    let outcome = null;
    try {
      const response = await fetchImpl(record.url, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${record.credential}`,
          'Cache-Control': 'no-store',
        },
        redirect: 'error',
        signal: record.controller.signal,
      });
      if (record.timedOut || record.abandoned) {
        await discardResponseBody(response);
        return;
      }
      if (!response || typeof response.status !== 'number') throw new ProtocolFailure();
      if (response.redirected === true || (response.url && !sameOrigin(response.url, record.url))) {
        await discardResponseBody(response);
        throw new ProtocolFailure();
      }
      if (response.status === 401 || response.status === 403) {
        // Withdraw private data as soon as the status is known. Body cancellation
        // may settle later; it must not delay revocation or free the request slot.
        if (activeGeneration(record)) {
          clearTimer();
          clearSnapshot();
          active = true;
          pollingStopped = true;
          state = { ...state, connection: 'auth_required', error: SAFE_ERRORS.auth };
          record.retryDelay = null;
          record.abandoned = true;
          record.viewResolved = true;
          emit();
          record.deferred.resolve(getState());
        }
        await discardResponseBody(response);
        return;
      } else if (response.status === 404) {
        outcome = { type: 'notFound' };
      } else if (response.status === 429) {
        outcome = { type: 'rateLimit', retryAfterMs: retryAfterMilliseconds(response, readNow()) };
      } else if (response.status >= 500 && response.status <= 599) {
        outcome = { type: 'server' };
      } else if (response.status !== 200 || (response.status >= 300 && response.status < 400)) {
        outcome = { type: 'protocol' };
      } else {
        const contentType = response.headers?.get?.('content-type') || '';
        if (!/^application\/json(?:\s*;.*)?$/i.test(String(contentType).trim())) {
          await discardResponseBody(response);
          throw new ProtocolFailure();
        }
        const bytes = await readResponseBytes(response);
        if (record.timedOut) return;
        const raw = parseJSONBytes(bytes);
        const validated = sanitizeSnapshot(raw, record.expectedAgentId, record.deviceId);
        outcome = { type: 'success', validated };
      }
      if (outcome && outcome.type !== 'success') await discardResponseBody(response);
    } catch (error) {
      if (record.timedOut || record.abandoned) return;
      if (error instanceof ProtocolFailure) outcome = { type: error.kind };
      else outcome = { type: 'network' };
    }

    if (outcome && activeGeneration(record)) {
      if (outcome.type === 'success') {
        const completedMono = readMono();
        const elapsed = Math.max(0, completedMono - record.startedMono);
        const previousEpoch = estimatedEpoch();
        const conservativeEpoch = outcome.validated.serverMs + elapsed;
        const anchorEpoch = previousEpoch === null ? conservativeEpoch : Math.max(conservativeEpoch, previousEpoch);
        estimatedClock = { anchorEpoch, anchorMono: completedMono, minimumEpoch: anchorEpoch };
        snapshotRecord = outcome.validated;
        lastSuccessAt = new Date(readNow()).toISOString();
        failureCount = 0;
        retryNotBeforeMono = null;
        pollingStopped = false;
        state = { ...state, connection: 'connected', error: null };
        emit();
        scheduleFreshnessNotification(snapshotRecord);
        scheduleNextSnapshotPoll(snapshotRecord);
        record.retryDelay = null;
      } else {
        fail(record, outcome.type, outcome);
      }
    }
  }

  function finishRequest(record) {
    if (record.timeoutTimer !== null) {
      try { clearTimeoutImpl(record.timeoutTimer); } catch { /* already fired */ }
      record.timeoutTimer = null;
    }
    const wasCurrent = inFlight === record;
    if (wasCurrent) {
      inFlight = null;
      stats.inFlight = 0;
      if (!record.viewResolved) {
        record.viewResolved = true;
        record.deferred.resolve(getState());
      }
      emit();
      if (queuedRequest) {
        resolveQueuedAfterFlight();
      } else if (record.retryDelay !== null && record.retryDelay !== undefined && activeGeneration(record) && !pollingStopped) {
        scheduleRetry(record.retryDelay, record.respectRetryAfter === true);
      }
    }
  }

  function startRequest(kind) {
    const deferred = defer();
    const controller = new AbortController();
    const url = config.snapshotURL;
    const record = {
      kind, generation, url, controller, deferred, promise: deferred.promise,
      viewResolved: false, timedOut: false, abandoned: false, timeoutTimer: null,
      retryDelay: null, startedMono: readMono(), credential: config.credential,
      expectedAgentId: config.expectedAgentId, deviceId: config.deviceId,
    };
    inFlight = record;
    stats.requests += 1;
    stats.inFlight = 1;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    state = { ...state, connection: 'connecting', error: null };
    emit();
    record.timeoutTimer = setTimeoutImpl(() => {
      if (inFlight !== record || record.viewResolved || record.abandoned) return;
      record.timedOut = true;
      try { controller.abort(); } catch { /* keep slot until underlying operation settles */ }
      fail(record, 'timeout');
      record.viewResolved = true;
      deferred.resolve(getState());
    }, Math.max(1, Number(requestTimeoutMs) || 8000));
    Promise.resolve().then(() => performRequest(record)).catch(() => {
      if (!record.timedOut && !record.abandoned) fail(record, 'network');
    }).finally(() => finishRequest(record));
    return record.promise;
  }

  function requestOnce(kind) {
    if (disposed || !active || pollingStopped || !config.enabled || !config.snapshotURL) return Promise.resolve(getState());
    if (retryNotBeforeMono !== null && readMono() < retryNotBeforeMono) return Promise.resolve(getState());
    if (inFlight) {
      if (inFlight.generation === generation && !inFlight.abandoned && !inFlight.timedOut) return inFlight.promise;
      return queueBehindOldRequest(kind);
    }
    return startRequest(kind);
  }

  function normalizeConfig(input) {
    if (!isPlainObject(input)) throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new TypeError(SAFE_ERRORS.invalidConfig);
    const enabled = input.enabled === true;
    let baseURL = input.baseURL ?? null;
    let expectedAgentId = input.expectedAgentId ?? null;
    let deviceId = input.deviceId ?? null;
    let credential = input.credential ?? null;
    if (baseURL !== null && typeof baseURL !== 'string') throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (expectedAgentId !== null && typeof expectedAgentId !== 'string') throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (deviceId !== null && typeof deviceId !== 'string') throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (credential !== null && typeof credential !== 'string') throw new TypeError(SAFE_ERRORS.invalidConfig);
    if ((typeof expectedAgentId === 'string' && expectedAgentId !== expectedAgentId.trim())
      || (typeof deviceId === 'string' && deviceId !== deviceId.trim())) throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (typeof baseURL === 'string') baseURL = baseURL.trim();
    if (typeof expectedAgentId === 'string') expectedAgentId = expectedAgentId.trim();
    if (typeof deviceId === 'string') deviceId = deviceId.trim();
    if (baseURL === '') baseURL = null;
    if (expectedAgentId === '') expectedAgentId = null;
    if (deviceId === '') deviceId = null;
    if (credential === '') credential = null;
    const parsed = baseURL === null ? null : validateBaseURL(baseURL);
    if (baseURL !== null && !parsed) throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (expectedAgentId !== null && !validIdentifier(expectedAgentId)) throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (deviceId !== null && !validIdentifier(deviceId)) throw new TypeError(SAFE_ERRORS.invalidConfig);
    if (credential !== null && !validCredential(credential)) throw new TypeError(SAFE_ERRORS.invalidConfig);
    const complete = Boolean(parsed && expectedAgentId && deviceId && credential);
    return {
      enabled: enabled && complete,
      baseURL,
      snapshotURL: parsed?.snapshotURL ?? null,
      expectedAgentId,
      deviceId,
      credential,
      complete,
    };
  }

  function sameConfig(left, right) {
    return left.enabled === right.enabled && left.baseURL === right.baseURL
      && left.expectedAgentId === right.expectedAgentId && left.deviceId === right.deviceId
      && left.credential === right.credential;
  }

  function configure(input) {
    if (disposed) return getState();
    let next;
    try {
      next = normalizeConfig(input);
    } catch {
      generation += 1;
      active = false;
      pollingStopped = true;
      retryNotBeforeMono = null;
      clearTimer();
      config = { enabled: false, baseURL: null, snapshotURL: null, expectedAgentId: null, deviceId: null, credential: null };
      clearSnapshot();
      state = { ...state, connection: 'protocol_error', error: SAFE_ERRORS.invalidConfig };
      cancelInFlight();
      if (queuedRequest) {
        queuedRequest.resolve(getState());
        queuedRequest = null;
      }
      emit();
      return getState();
    }
    if (sameConfig(config, next)) return getState();
    generation += 1;
    active = false;
    pollingStopped = false;
    failureCount = 0;
    retryNotBeforeMono = null;
    clearTimer();
    config = next;
    clearSnapshot();
    if (!config.enabled) {
      state = { ...state, connection: input.enabled === true && !next.complete ? 'disconnected' : 'disabled', error: input.enabled === true && !next.complete ? SAFE_ERRORS.incomplete : null };
      pollingStopped = input.enabled === true && !next.complete;
    } else {
      state = { ...state, connection: 'disconnected', error: null };
    }
    cancelInFlight();
    if (queuedRequest) {
      queuedRequest.resolve(getState());
      queuedRequest = null;
    }
    emit();
    return getState();
  }

  function connect() {
    if (disposed) return Promise.resolve(getState());
    if (!config.enabled || !config.complete) {
      if (!config.enabled && config.complete) {
        active = false;
        pollingStopped = false;
        clearTimer();
        state = { ...state, connection: 'disabled', error: null };
        emit();
      } else {
        active = false;
        pollingStopped = true;
        state = { ...state, connection: 'disconnected', error: SAFE_ERRORS.incomplete };
        emit();
      }
      return Promise.resolve(getState());
    }
    if (retryNotBeforeMono !== null && readMono() < retryNotBeforeMono) return Promise.resolve(getState());
    active = true;
    pollingStopped = false;
    failureCount = 0;
    clearTimer();
    state = { ...state, connection: 'connecting', error: null };
    emit();
    return requestOnce('connect');
  }

  function disconnect() {
    if (disposed) return getState();
    generation += 1;
    active = false;
    pollingStopped = true;
    failureCount = 0;
    retryNotBeforeMono = null;
    clearTimer();
    clearSnapshot();
    state = { ...state, connection: config.enabled ? 'disconnected' : 'disabled', error: null };
    cancelInFlight();
    if (queuedRequest) {
      queuedRequest.resolve(getState());
      queuedRequest = null;
    }
    emit();
    return getState();
  }

  function refresh() {
    if (disposed || !active || pollingStopped) return Promise.resolve(getState());
    if (retryNotBeforeMono !== null && readMono() < retryNotBeforeMono) return Promise.resolve(getState());
    clearTimer();
    return requestOnce('manual');
  }

  function resume() {
    if (disposed || !active || pollingStopped || !config.enabled) return getState();
    if (retryNotBeforeMono !== null && readMono() < retryNotBeforeMono) return getState();
    clearTimer();
    scheduleFreshnessNotification(snapshotRecord);
    requestOnce('resume');
    return getState();
  }

  function dispose() {
    if (disposed) return getState();
    disposed = true;
    generation += 1;
    active = false;
    pollingStopped = true;
    retryNotBeforeMono = null;
    clearTimer();
    config = { enabled: false, baseURL: null, snapshotURL: null, expectedAgentId: null, deviceId: null, credential: null };
    clearSnapshot();
    state = { ...state, connection: 'disconnected', error: null };
    cancelInFlight();
    if (queuedRequest) {
      queuedRequest.resolve(getState());
      queuedRequest = null;
    }
    emit();
    return getState();
  }

  return { configure, connect, disconnect, refresh, getState, resume, dispose };
}

module.exports = {
  createPetStateClient,
  MAX_RESPONSE_BYTES,
  validateBaseURL,
  parseDate,
  sanitizeSnapshot,
};
