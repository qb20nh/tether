import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDailyPayloadService,
  normalizeDailyPayload,
  utcDateIdFromMs,
} from '../../src/app/daily_payload_service.js';

const DAILY_URL = 'https://example.com/daily/today.json';

const createResponse = ({ ok = true, json = null } = {}) => ({
  ok,
  async json() {
    return json;
  },
});

const createDailyPayload = ({
  dailyId = '2026-03-07',
  hardInvalidateAtUtcMs = Date.UTC(2026, 2, 7, 0, 0, 0),
} = {}) => ({
  schemaVersion: 1,
  poolVersion: 'pool-v1',
  dailyId,
  dailySlot: 7,
  canonicalKey: 'abc',
  generatedAtUtcMs: Date.UTC(2026, 2, 6, 12, 0, 0),
  hardInvalidateAtUtcMs,
  level: {
    name: `Daily ${dailyId}`,
    grid: ['..', '..'],
    stitches: [[0, 0]],
    cornerCounts: [[0, 0, 2]],
  },
});

test('normalizeDailyPayload accepts valid payload and rejects malformed payloads', () => {
  const valid = createDailyPayload();
  const normalized = normalizeDailyPayload(valid);
  assert.equal(normalized.dailyId, '2026-03-07');
  assert.equal(Array.isArray(normalized.level.grid), true);
  assert.equal(normalized.level.grid.length, 2);

  assert.equal(normalizeDailyPayload(null), null);
  assert.equal(normalizeDailyPayload({}), null);
  assert.equal(normalizeDailyPayload({ ...valid, dailyId: '20260307' }), null);
  assert.equal(normalizeDailyPayload({ ...valid, hardInvalidateAtUtcMs: 'x' }), null);
  assert.equal(normalizeDailyPayload({ ...valid, level: { ...valid.level, grid: [] } }), null);
  assert.equal(normalizeDailyPayload({ ...valid, level: { ...valid.level, stitches: [[0]] } }), null);
  assert.equal(normalizeDailyPayload({ ...valid, level: { ...valid.level, cornerCounts: [[0, 1]] } }), null);
});

test('resolveDailyBootPayload returns empty boot payload when fetch fails', async () => {
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    fetchImpl: async () => createResponse({ ok: false }),
  });

  const out = await service.resolveDailyBootPayload();
  assert.deepEqual(out, {
    dailyLevel: null,
    dailyId: null,
    hardInvalidateAtUtcMs: null,
    stalePayload: null,
  });
});

test('resolveDailyBootPayload returns stale payload when remote daily is in the future', async () => {
  const nowMs = Date.UTC(2026, 2, 7, 12, 0, 0);
  const payload = createDailyPayload({ dailyId: '2026-03-08' });

  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => nowMs,
    fetchImpl: async () => createResponse({ json: payload }),
  });

  const out = await service.resolveDailyBootPayload();
  assert.equal(out.dailyLevel, null);
  assert.equal(out.dailyId, null);
  assert.equal(out.hardInvalidateAtUtcMs, payload.hardInvalidateAtUtcMs);
  assert.deepEqual(out.stalePayload, normalizeDailyPayload(payload));
});

test('resolveDailyBootPayload performs stale bypass fetch when grace window elapsed', async () => {
  const nowMs = Date.UTC(2026, 2, 7, 12, 0, 0);
  const graceMs = 60 * 1000;
  const stale = createDailyPayload({
    dailyId: '2026-03-06',
    hardInvalidateAtUtcMs: nowMs - graceMs - 1,
  });
  const fresh = createDailyPayload({ dailyId: '2026-03-07' });

  const urls = [];
  let callCount = 0;
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => nowMs,
    dailyHardInvalidateGraceMs: graceMs,
    fetchImpl: async (url) => {
      urls.push(url);
      callCount += 1;
      return createResponse({ json: callCount === 1 ? stale : fresh });
    },
  });

  const out = await service.resolveDailyBootPayload();
  assert.equal(urls.length, 2);
  assert.equal(urls[1].includes('_dailycb='), true);
  assert.equal(out.dailyId, '2026-03-07');
  assert.equal(out.stalePayload, null);
  assert.deepEqual(out.dailyLevel, normalizeDailyPayload(fresh).level);
});

test('resolveDailyBootPayload keeps stale payload when still not today after bypass', async () => {
  const nowMs = Date.UTC(2026, 2, 7, 12, 0, 0);
  const stale = createDailyPayload({
    dailyId: '2026-03-05',
    hardInvalidateAtUtcMs: nowMs - (60 * 1000) - 1,
  });

  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => nowMs,
    fetchImpl: async () => createResponse({ json: stale }),
  });

  const out = await service.resolveDailyBootPayload();
  assert.equal(out.dailyLevel, null);
  assert.equal(out.dailyId, null);
  assert.equal(out.hardInvalidateAtUtcMs, stale.hardInvalidateAtUtcMs);
  assert.deepEqual(out.stalePayload, normalizeDailyPayload(stale));
});

test('setupDailyHardInvalidationWatcher refetches on visibilitychange once threshold passes', async () => {
  const baseMs = Date.UTC(2026, 2, 7, 0, 0, 0);
  let nowMs = baseMs + 500;
  let reloadCount = 0;

  const listeners = new Map();
  const windowObj = {
    location: {
      reload() {
        reloadCount += 1;
      },
    },
    setTimeout() {
      return 1;
    },
  };
  const documentObj = {
    visibilityState: 'hidden',
    addEventListener(eventName, handler) {
      listeners.set(eventName, handler);
    },
  };

  const payloadToday = createDailyPayload({ dailyId: utcDateIdFromMs(baseMs) });
  let fetchCount = 0;
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    dailyHardInvalidateGraceMs: 1000,
    now: () => nowMs,
    fetchImpl: async () => {
      fetchCount += 1;
      return createResponse({ json: payloadToday });
    },
    windowObj,
    documentObj,
  });

  service.setupDailyHardInvalidationWatcher({
    dailyId: '2026-03-06',
    hardInvalidateAtUtcMs: baseMs,
  });

  assert.equal(typeof listeners.get('visibilitychange'), 'function');
  assert.equal(fetchCount, 0);
  assert.equal(reloadCount, 0);

  nowMs = baseMs + 1500;
  documentObj.visibilityState = 'visible';
  listeners.get('visibilitychange')();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(fetchCount, 1);
  assert.equal(reloadCount, 1);
});

const RAW_BASE = 'https://raw.githubusercontent.com/qb20nh/tether/main/public/daily/';
const dayStart = (id) => Date.parse(`${id}T00:00:00Z`);
const exactPayload = (dailyId, extra = {}) => ({
  ...createDailyPayload({ dailyId, hardInvalidateAtUtcMs: dayStart(dailyId) + 86400000 }),
  generatedAtUtcMs: dayStart(dailyId) + 1000,
  ...extra,
});

const independentService = (options = {}) => createDailyPayloadService({
  dailyPayloadUrl: DAILY_URL,
  dailyPayloadBaseUrl: RAW_BASE,
  now: () => dayStart('2026-03-07') + 1000,
  ...options,
});

test('independent daily uses a CORS-simple GET of the specific UTC date', async () => {
  const payload = exactPayload('2026-03-07');
  const requests = [];
  const service = independentService({
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return createResponse({ json: payload });
    },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, payload.dailyId);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, RAW_BASE + '2026-03-07.json');
  assert.equal(requests[0].options.headers, undefined);
  assert.equal(requests[0].options.credentials, 'omit');
});

test('independent daily falls back to raw today during migration, not stale Pages', async () => {
  const payload = exactPayload('2026-03-07');
  const requests = [];
  const service = independentService({
    fetchImpl: async (url) => {
      requests.push(url);
      return url.includes('today.json')
        ? createResponse({ json: payload })
        : createResponse({ ok: false });
    },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, payload.dailyId);
  assert.equal(requests.length, 2);
  assert.equal(new URL(requests[1]).pathname.endsWith('/today.json'), true);
});

test('independent daily rejects past, future, invalid schema and invalid expiry', async () => {
  for (const payload of [
    exactPayload('2026-03-06'),
    exactPayload('2026-03-08'),
    exactPayload('2026-03-07', { schemaVersion: 2 }),
    exactPayload('2026-03-07', { hardInvalidateAtUtcMs: 1 }),
    exactPayload('2026-03-07', { dailySlot: -1 }),
  ]) {
    const service = independentService({ fetchImpl: async () => createResponse({ json: payload }) });
    assert.equal((await service.resolveDailyBootPayload()).dailyId, null);
  }
});

test('old and independent clients re-evaluate date when a request crosses UTC midnight', async () => {
  for (const rawBase of [null, RAW_BASE]) {
    let nowMs = dayStart('2026-03-07') - 1000;
    let calls = 0;
    const service = independentService({
      dailyPayloadBaseUrl: rawBase,
      now: () => nowMs,
      fetchImpl: async () => {
        if (++calls === 1) {
          nowMs += 2000;
          return createResponse({ json: exactPayload('2026-03-06') });
        }
        return createResponse({ json: exactPayload('2026-03-07') });
      },
    });
    assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  }
});

test('offline cache only serves the requested day, not yesterday', async () => {
  let nowMs = dayStart('2026-03-07') + 1000;
  let offline = false;
  const service = independentService({
    now: () => nowMs,
    fetchImpl: async () => {
      if (offline) throw new Error('offline');
      return createResponse({ json: exactPayload('2026-03-07') });
    },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  offline = true;
  assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  nowMs += 86400000;
  assert.equal((await service.resolveDailyBootPayload()).dailyId, null);
});

test('concurrent same-day responses cannot replace the first accepted puzzle', async () => {
  const waiters = [];
  const service = independentService({
    fetchImpl: () => new Promise((resolve) => waiters.push(resolve)),
  });
  const first = service.fetchDailyPayload();
  const second = service.fetchDailyPayload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  waiters[0](createResponse({ json: exactPayload('2026-03-07', { canonicalKey: 'first' }) }));
  assert.equal((await first).canonicalKey, 'first');
  waiters[1](createResponse({ json: exactPayload('2026-03-07', { canonicalKey: 'second' }) }));
  assert.equal((await second).canonicalKey, 'first');
});

test('missing daily at boot retries on connectivity recovery without duplicate reloads', async () => {
  let reloads = 0;
  const listeners = new Map();
  const service = independentService({
    fetchImpl: async () => createResponse({ json: exactPayload('2026-03-07') }),
    windowObj: {
      setTimeout: () => 1,
      clearTimeout: () => {},
      addEventListener: (name, fn) => listeners.set(name, fn),
    },
    documentObj: { visibilityState: 'visible', addEventListener: (name, fn) => listeners.set(name, fn) },
    reloadApp: () => { reloads += 1; },
  });
  service.setupDailyHardInvalidationWatcher({ dailyId: null, hardInvalidateAtUtcMs: null });
  listeners.get('online')();
  listeners.get('visibilitychange')();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reloads, 1);
});

test('relative daily endpoints never derive their destination from the address bar', async () => {
  const requests = [];
  const service = createDailyPayloadService({
    dailyPayloadUrl: './daily/today.json',
    now: () => dayStart('2026-03-07') + 1000,
    windowObj: { get location() { throw new Error('Address bar must not be read'); } },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return createResponse({ json: exactPayload('2026-03-07') });
    },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  assert.equal(requests[0].url, './daily/today.json?_daily=2026-03-07');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.redirect, 'error');
});

test('daily endpoint configuration rejects unsupported transports and ambiguous URLs', () => {
  for (const dailyPayloadUrl of ['file:///daily/today.json', 'http://example.com/daily/today.json',
    '//example.com/daily/today.json', 'https://example.com/daily/today.json#fragment']) {
    assert.throws(() => createDailyPayloadService({ dailyPayloadUrl }));
  }
  assert.throws(() => createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    dailyPayloadBaseUrl: 'https://example.com/daily/?query=1',
  }));
});

test('configured HTTPS endpoint preserves query parameters without using a window URL', async () => {
  let request;
  const service = createDailyPayloadService({
    dailyPayloadUrl: 'https://example.com/daily/today.json?channel=prod',
    now: () => dayStart('2026-03-07') + 1000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return createResponse({ json: exactPayload('2026-03-07') });
    },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  const url = new URL(request.url);
  assert.equal(url.searchParams.get('channel'), 'prod');
  assert.equal(url.searchParams.get('_daily'), '2026-03-07');
  assert.equal(request.options.redirect, 'error');
});

test('bare and parent-relative overrides preserve browser-relative fetch semantics', async () => {
  for (const endpoint of ['daily/today.json', '../daily/today.json', './daily/today.json', '/daily/today.json']) {
    let target;
    const service = createDailyPayloadService({
      dailyPayloadUrl: endpoint,
      now: () => dayStart('2026-03-07') + 1000,
      fetchImpl: async (url) => {
        target = url;
        return createResponse({ json: exactPayload('2026-03-07') });
      },
    });
    assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
    assert.equal(target, endpoint + '?_daily=2026-03-07');
  }
});

test('legacy fetch timeout releases recovery gate and allows another request', async () => {
  let calls = 0;
  let aborted = false;
  let reloads = 0;
  const listeners = new Map();
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => dayStart('2026-03-07') + 1000,
    requestTimeoutMs: 5,
    fetchImpl: async (url, options) => {
      if (++calls === 1) {
        options.signal.addEventListener('abort', () => { aborted = true; });
        return new Promise(() => {});
      }
      return createResponse({ json: exactPayload('2026-03-07') });
    },
    windowObj: {
      setTimeout: () => 1,
      clearTimeout: () => {},
      addEventListener: (name, fn) => listeners.set(name, fn),
    },
    documentObj: { visibilityState: 'visible', addEventListener: (name, fn) => listeners.set(name, fn) },
    reloadApp: () => { reloads += 1; },
  });
  service.setupDailyHardInvalidationWatcher({ dailyId: null, hardInvalidateAtUtcMs: null });
  listeners.get('online')();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(aborted, true);
  listeners.get('visibilitychange')();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 2);
  assert.equal(reloads, 1);
});

test('invalid client clocks do not fetch, and valid time recovers without reload loops', async () => {
  let nowMs = NaN;
  let calls = 0;
  const service = independentService({
    now: () => nowMs,
    fetchImpl: async () => { calls += 1; return createResponse({ json: exactPayload('2026-03-07') }); },
  });
  for (const value of [NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, null, 0.5]) {
    nowMs = value;
    assert.equal((await service.resolveDailyBootPayload()).dailyId, null);
  }
  assert.equal(calls, 0);
  nowMs = dayStart('2026-03-07') + 1000;
  assert.equal((await service.resolveDailyBootPayload()).dailyId, '2026-03-07');
  assert.equal(calls, 1);
});

test('clock watcher handles forward and backward date jumps and re-arms after early timer', async () => {
  const base = dayStart('2026-03-07');
  for (const [bootId, newId] of [['2026-03-07', '2026-03-08'], ['2026-03-07', '2026-03-06']]) {
    let nowMs = base + 1000;
    let callback;
    let delay;
    let fetches = 0;
    let reloads = 0;
    const service = independentService({
      now: () => nowMs,
      fetchImpl: async () => { fetches++; return createResponse({ json: exactPayload(newId) }); },
      windowObj: {
        setTimeout: (fn, ms) => { callback = fn; delay = ms; return 1; },
        clearTimeout: () => {},
        addEventListener: () => {},
      },
      documentObj: { visibilityState: 'visible', addEventListener: () => {} },
      reloadApp: () => { reloads++; },
    });
    service.setupDailyHardInvalidationWatcher({ dailyId: bootId, hardInvalidateAtUtcMs: base + 86400000 });
    assert.ok(delay > 0 && delay <= 30000);
    callback(); // Early callback or backward clock within the same UTC day.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetches, 0);
    assert.ok(delay > 0 && delay <= 30000);
    nowMs = NaN;
    callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetches, 0);
    assert.ok(delay > 0 && delay <= 30000);
    nowMs = dayStart(newId) + 120000;
    callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(fetches, 1);
    assert.equal(reloads, 1);
  }
});

test('UTC leap-second boundary follows POSIX milliseconds; repeated final ms retains one date', () => {
  const end = Date.parse('2016-12-31T23:59:59.999Z');
  assert.equal(utcDateIdFromMs(end), '2016-12-31');
  assert.equal(utcDateIdFromMs(end), '2016-12-31');
  assert.equal(utcDateIdFromMs(end + 1), '2017-01-01');
  assert.equal(utcDateIdFromMs(Date.parse('2016-12-31T23:59:60Z')), null);
});

test('legacy payload requests reject invalid UTC dates and out-of-range clocks', async () => {
  let calls = 0;
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => NaN,
    fetchImpl: async () => { calls++; return createResponse({ json: exactPayload('2026-03-07') }); },
  });
  assert.equal((await service.resolveDailyBootPayload()).dailyId, null);
  assert.equal(calls, 0);
  assert.equal(normalizeDailyPayload({ ...exactPayload('2026-03-07'), dailyId: '2026-02-30' }), null);
});

test('legacy payload expiry cannot stretch the current UTC daily countdown or block rollover', async () => {
  let nowMs = dayStart('2026-03-07') + 1000;
  let timer;
  let reloaded = 0;
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    now: () => nowMs,
    fetchImpl: async () => createResponse({ json: exactPayload(utcDateIdFromMs(nowMs), {
      hardInvalidateAtUtcMs: Number.MAX_SAFE_INTEGER,
    }) }),
    windowObj: {
      setTimeout: (callback) => { timer = callback; return 1; },
      clearTimeout: () => {},
      addEventListener: () => {},
    },
    documentObj: { visibilityState: 'visible', addEventListener: () => {} },
    reloadApp: () => { reloaded++; },
  });
  const boot = await service.resolveDailyBootPayload();
  assert.equal(boot.hardInvalidateAtUtcMs, dayStart('2026-03-08'));
  service.setupDailyHardInvalidationWatcher({ ...boot, hardInvalidateAtUtcMs: Number.MAX_SAFE_INTEGER });
  nowMs = dayStart('2026-03-08') + 1000;
  timer();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reloaded, 0); // Existing grace preserved.
  nowMs = dayStart('2026-03-08') + 61000;
  timer();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reloaded, 1);
});


test('dated client retrieves the prepublished successor at the UTC boundary without legacy grace', async () => {
  const midnight = dayStart('2028-02-29');
  let nowMs = midnight - 1;
  let timer;
  let reloads = 0;
  const requested = [];
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    dailyPayloadBaseUrl: RAW_BASE,
    now: () => nowMs,
    fetchImpl: async (url) => {
      requested.push(url);
      return createResponse({ json: exactPayload(utcDateIdFromMs(nowMs)) });
    },
    windowObj: { setTimeout: (fn) => { timer = fn; return 1; }, clearTimeout() {}, addEventListener() {} },
    documentObj: { visibilityState: 'visible', addEventListener() {} },
    reloadApp: () => { reloads++; },
  });
  const boot = await service.resolveDailyBootPayload();
  assert.equal(boot.dailyId, '2028-02-28');
  service.setupDailyHardInvalidationWatcher(boot);
  nowMs = midnight;
  timer();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reloads, 1);
  assert.equal(requested.length, 2);
  assert.match(requested[1], /2028-02-29\.json/);
});


test('dated boot rejects stale fallback and immediately schedules a cache-bypassing recovery', async () => {
  const nowMs = dayStart('2028-02-29');
  const requests = [];
  let timer, delay, available = false, reloads = 0;
  const service = createDailyPayloadService({
    dailyPayloadUrl: DAILY_URL,
    dailyPayloadBaseUrl: RAW_BASE,
    now: () => nowMs,
    fetchImpl: async (url) => {
      requests.push(url);
      return createResponse({ json: exactPayload(available ? '2028-02-29' : '2028-02-28') });
    },
    windowObj: { setTimeout(fn, ms) { timer = fn; delay = ms; return 1; }, clearTimeout() {}, addEventListener() {} },
    documentObj: { visibilityState: 'visible', addEventListener() {} },
    reloadApp: () => { reloads++; },
  });
  const boot = await service.resolveDailyBootPayload();
  assert.equal(boot.dailyId, null);
  assert.equal(boot.stalePayload, null);
  service.setupDailyHardInvalidationWatcher(boot);
  assert.equal(delay, 25);
  available = true;
  timer();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reloads, 1);
  assert.match(requests.at(-1), /2028-02-29\.json\?_dailycb=/);
});
