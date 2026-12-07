import { normalizeDailyPayload } from '../shared/daily_payload_schema.js';
import { utcDateIdFromMs, parseUtcDateIdStartMs } from '../shared/utc_date.js';
import { createDailyPayloadCache } from './daily_payload_cache.js';



// Only explicitly supplied build-time endpoints and same-origin relative
// paths are supported. Never derive a request destination from window.location.
const RELATIVE_ORIGIN = 'https://tether.invalid';
const normalizeEndpoint = (value, directory = false) => {
  if (typeof value !== 'string' || !value || value !== value.trim()
    || /[\\\u0000-\u001f\u007f]/.test(value) || value.startsWith('//')) {
    throw new Error('Invalid daily endpoint');
  }
  const relative = !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
  const url = relative ? new URL(value, RELATIVE_ORIGIN + '/app/sub/') : new URL(value);
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash
    || (relative ? url.origin !== RELATIVE_ORIGIN : url.protocol !== 'https:' && !localHttp)) {
    throw new Error('Invalid daily endpoint');
  }
  if (directory && (url.search || !value.endsWith('/'))) throw new Error('Invalid daily directory');
  // Preserve the relative reference exactly. Synthetic-base resolution is
  // used only for validation, not to rewrite the fetch destination.
  return relative ? value : url.toString();
};

const appendDailyQuery = (endpoint, nowMs, bypassCache, includeDate = true) => {
  const separator = endpoint.indexOf('?');
  const path = separator < 0 ? endpoint : endpoint.slice(0, separator);
  const query = separator < 0 ? '' : endpoint.slice(separator + 1);
  const params = new URLSearchParams(query);
  if (includeDate) params.set('_daily', utcDateIdFromMs(nowMs));
  if (bypassCache) params.set('_dailycb', String(nowMs));
  const suffix = params.toString();
  return suffix ? `${path}?${suffix}` : path;
};

export function createDailyPayloadService(options = {}) {
  const {
    dailyPayloadUrl,
    dailyPayloadBaseUrl = null,
    dailyCache = createDailyPayloadCache(),
    requestTimeoutMs = 3000,
    retryDelayMs = 30000,
    dailyHardInvalidateGraceMs = 60 * 1000,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    now = () => Date.now(),
    windowObj = typeof window === 'undefined' ? undefined : window,
    documentObj = typeof document === 'undefined' ? undefined : document,
    reloadApp = () => {
      if (windowObj?.location && typeof windowObj.location.reload === 'function') {
        windowObj.location.reload();
      }
    },
  } = options;

  const legacyEndpoint = normalizeEndpoint(dailyPayloadUrl);
  const datedEndpoint = dailyPayloadBaseUrl ? normalizeEndpoint(dailyPayloadBaseUrl, true) : null;
  const rolloverGraceMs = datedEndpoint ? 0 : dailyHardInvalidateGraceMs;

  const resolveDailyPayloadRequestUrl = ({ bypassCache = false, nowMs = now() } = {}) =>
    appendDailyQuery(legacyEndpoint, nowMs, bypassCache);

  const fetchJsonWithTimeout = async (url) => {
    if (typeof fetchImpl !== 'function') return null;
    const controller = new AbortController();
    let timeout;
    const deadline = new Promise((resolve) => {
      timeout = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, requestTimeoutMs);
    });
    try {
      const request = (async () => {
        const response = await fetchImpl(url, {
          cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        return response.ok ? response.json() : null;
      })();
      return await Promise.race([request, deadline]);
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const fetchLegacyDailyPayload = async ({ bypassCache = false } = {}) => {
    const nowMs = now();
    if (!utcDateIdFromMs(nowMs)) return null;
    return normalizeDailyPayload(await fetchJsonWithTimeout(resolveDailyPayloadRequestUrl({ bypassCache, nowMs })));
  };

  const cacheKey = (id) => `${datedEndpoint}|${id}`;
  const currentPayload = (raw, id) => {
    const payload = normalizeDailyPayload(raw);
    const start = parseUtcDateIdStartMs(id);
    if (!payload || payload.dailyId !== id || payload.schemaVersion !== 1
      || !payload.poolVersion || !Number.isInteger(payload.dailySlot)
      || payload.dailySlot < 0 || !payload.canonicalKey
      || !Number.isInteger(payload.generatedAtUtcMs)
      || payload.generatedAtUtcMs < start || payload.generatedAtUtcMs >= start + 86400000
      || payload.hardInvalidateAtUtcMs !== start + 86400000) return null;
    return payload;
  };

  const fetchValidated = async (url, id) =>
    currentPayload(await fetchJsonWithTimeout(url), id);

  const fetchIndependentDaily = async ({ bypassCache = false } = {}) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const nowMs = now();
      const id = utcDateIdFromMs(nowMs);
      if (!id) return null;
      const cached = currentPayload(await dailyCache.get(cacheKey(id)), id);
      if (utcDateIdFromMs(now()) !== id) continue;
      if (cached && !bypassCache) return cached;
      const url = appendDailyQuery(`${datedEndpoint}${id}.json`, nowMs, bypassCache, false);
      let payload = await fetchValidated(url, id);
      // Legacy endpoint is a migration fallback, not an authority for dates.
      // The raw today.json fallback also serves clients before the first
      // dated publication without requiring a Pages deployment.
      if (!payload) {
        const fallback = appendDailyQuery(`${datedEndpoint}today.json`, nowMs, bypassCache);
        payload = await fetchValidated(fallback, id);
      }
      if (!payload) payload = await fetchValidated(resolveDailyPayloadRequestUrl({ bypassCache, nowMs }), id);
      if (utcDateIdFromMs(now()) !== id) continue;
      const accepted = payload
        ? await dailyCache.accept(cacheKey(id), payload)
        : await dailyCache.get(cacheKey(id));
      if (utcDateIdFromMs(now()) !== id) continue;
      return currentPayload(accepted, id);
    }
    return null;
  };

  const fetchDailyPayload = (options = {}) => datedEndpoint
    ? fetchIndependentDaily(options)
    : fetchLegacyDailyPayload(options);

  const resolveDailyBootPayload = async () => {
    let nowMs = now();
    let todayId = utcDateIdFromMs(nowMs);

    let payload = await fetchDailyPayload();
    // A request started before midnight is not evidence for the new day.
    if (utcDateIdFromMs(now()) !== todayId) {
      nowMs = now();
      todayId = utcDateIdFromMs(nowMs);
      payload = await fetchDailyPayload({ bypassCache: true });
    }
    if (!payload || !todayId || utcDateIdFromMs(now()) !== todayId) {
      return {
        dailyLevel: null,
        dailyId: null,
        hardInvalidateAtUtcMs: null,
        stalePayload: null,
      };
    }

    if (payload.dailyId > todayId) {
      return {
        dailyLevel: null,
        dailyId: null,
        hardInvalidateAtUtcMs: payload.hardInvalidateAtUtcMs,
        stalePayload: payload,
      };
    }

    // Independent fetches already reject any non-current payload; only legacy
    // boots can reach this stale-payload retry.
    if (!datedEndpoint && payload.dailyId !== todayId && nowMs > (payload.hardInvalidateAtUtcMs + rolloverGraceMs)) {
      const bypassPayload = await fetchDailyPayload({ bypassCache: true });
      if (bypassPayload) payload = bypassPayload;
      todayId = utcDateIdFromMs(now());
    }

    if (!todayId || payload.dailyId !== todayId) {
      return {
        dailyLevel: null,
        dailyId: null,
        hardInvalidateAtUtcMs: payload.hardInvalidateAtUtcMs,
        stalePayload: payload,
      };
    }

    return {
      dailyLevel: payload.level,
      dailyId: payload.dailyId,
      hardInvalidateAtUtcMs: parseUtcDateIdStartMs(todayId) + 86400000,
      stalePayload: null,
    };
  };

  const setupDailyHardInvalidationWatcher = (bootDaily) => {
    if (!bootDaily || !windowObj || !documentObj) return;
    const bootDateStart = parseUtcDateIdStartMs(bootDaily.dailyId);
    const thresholdMs = bootDateStart === null
      ? now()
      : bootDateStart + 86400000 + rolloverGraceMs;
    let reloading = false;
    let inFlight = null;
    let timer = null;
    const schedule = (delay) => {
      if (timer !== null) windowObj.clearTimeout?.(timer);
      timer = windowObj.setTimeout(() => {
        timer = null;
        void maybeRefetch();
      }, delay);
    };
    const scheduleNext = () => {
      // Re-evaluate wall-clock changes even while the tab remains visible.
      // Never pass a multi-day delay (or NaN) to a browser timer.
      const remaining = thresholdMs - now();
      const delay = Number.isFinite(remaining) && remaining > 0
        ? Math.min(retryDelayMs, remaining + 25)
        : retryDelayMs;
      schedule(delay);
    };
    const maybeRefetch = () => {
      if (reloading) return;
      if (inFlight) return inFlight;
      const nowMs = now();
      const id = utcDateIdFromMs(nowMs);
      const isBackwardDate = id && bootDaily.dailyId && id < bootDaily.dailyId;
      if (!id || (bootDaily.dailyId && id === bootDaily.dailyId)
        || (!isBackwardDate && bootDaily.dailyId && nowMs < thresholdMs)) {
        scheduleNext();
        return;
      }
      inFlight = (async () => {
        try {
          const payload = await fetchDailyPayload({ bypassCache: true });
          if (payload?.dailyId !== utcDateIdFromMs(now())) return;
          if (bootDaily.dailyId !== payload.dailyId) {
            reloading = true;
            reloadApp();
          }
        } finally {
          inFlight = null;
          if (!reloading) schedule(retryDelayMs);
        }
      })();
      return inFlight;
    };
    // Missing payloads should retry immediately even when the clock was invalid.
    if (!bootDaily.dailyId) schedule(25);
    else scheduleNext();
    documentObj.addEventListener('visibilitychange', () => {
      if (documentObj.visibilityState === 'visible') void maybeRefetch();
    });
    windowObj.addEventListener?.('online', () => { void maybeRefetch(); });
  };

  return {
    fetchDailyPayload,
    resolveDailyBootPayload,
    setupDailyHardInvalidationWatcher,
  };
}

export { normalizeDailyPayload } from '../shared/daily_payload_schema.js';
export { utcDateIdFromMs } from '../shared/utc_date.js';