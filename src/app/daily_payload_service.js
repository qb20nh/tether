import { normalizeDailyPayload } from '../shared/daily_payload_schema.js';
import { utcDateIdFromMs, parseUtcDateIdStartMs } from '../shared/utc_date.js';
import { createDailyPayloadCache } from './daily_payload_cache.js';



// Only explicitly supplied build-time endpoints and same-origin relative
// paths are supported. Never derive a request destination from window.location.
const RELATIVE_ORIGIN = 'https://tether.invalid';
const normalizeEndpoint = (value, directory = false) => {
  if (typeof value !== 'string' || !value || value.includes('\\')) {
    throw new Error('Invalid daily endpoint');
  }
  const relative = value.startsWith('./') || (value.startsWith('/') && !value.startsWith('//'));
  const url = relative ? new URL(value, RELATIVE_ORIGIN) : new URL(value);
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash
    || (relative ? url.origin !== RELATIVE_ORIGIN : url.protocol !== 'https:' && !localHttp)) {
    throw new Error('Invalid daily endpoint');
  }
  if (directory) {
    if (url.search || !url.pathname.endsWith('/')) throw new Error('Invalid daily directory');
  }
  return relative ? (value.startsWith('./') ? '.' : '') + url.pathname + url.search : url.toString();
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

  const resolveDailyPayloadRequestUrl = ({ bypassCache = false } = {}) =>
    appendDailyQuery(legacyEndpoint, now(), bypassCache);

  const fetchLegacyDailyPayload = async ({ bypassCache = false } = {}) => {
    if (typeof fetchImpl !== 'function') return null;

    try {
      const url = resolveDailyPayloadRequestUrl({ bypassCache });
      const response = await fetchImpl(url, {
        cache: 'no-store', credentials: 'omit', redirect: 'error',
      });

      if (!response.ok) return null;
      const parsed = normalizeDailyPayload(await response.json());
      return parsed;
    } catch {
      return null;
    }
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

  const fetchValidated = async (url, id) => {
    if (typeof fetchImpl !== 'function') return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      // GitHub Raw rejects the existing custom-header CORS preflight.
      const response = await fetchImpl(url, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      return response.ok ? currentPayload(await response.json(), id) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const fetchIndependentDaily = async ({ bypassCache = false } = {}) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const id = utcDateIdFromMs(now());
      const cached = currentPayload(await dailyCache.get(cacheKey(id)), id);
      if (utcDateIdFromMs(now()) !== id) continue;
      if (cached && !bypassCache) return cached;
      const url = appendDailyQuery(`${datedEndpoint}${id}.json`, now(), bypassCache, false);
      let payload = await fetchValidated(url, id);
      // Legacy endpoint is a migration fallback, not an authority for dates.
      // The raw today.json fallback also serves clients before the first
      // dated publication without requiring a Pages deployment.
      if (!payload) {
        const fallback = appendDailyQuery(`${datedEndpoint}today.json`, now(), bypassCache);
        payload = await fetchValidated(fallback, id);
      }
      if (!payload) payload = await fetchValidated(resolveDailyPayloadRequestUrl({ bypassCache }), id);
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
    if (!payload) {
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

    if (payload.dailyId !== todayId && nowMs > (payload.hardInvalidateAtUtcMs + dailyHardInvalidateGraceMs)) {
      const bypassPayload = await fetchDailyPayload({ bypassCache: true });
      if (bypassPayload) payload = bypassPayload;
      todayId = utcDateIdFromMs(now());
    }

    if (payload.dailyId !== todayId) {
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
      hardInvalidateAtUtcMs: payload.hardInvalidateAtUtcMs,
      stalePayload: null,
    };
  };

  const setupDailyHardInvalidationWatcher = (bootDaily) => {
    if (!bootDaily || !windowObj || !documentObj) return;
    const thresholdMs = Number.isInteger(bootDaily.hardInvalidateAtUtcMs) && bootDaily.dailyId
      ? bootDaily.hardInvalidateAtUtcMs + dailyHardInvalidateGraceMs
      : now();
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
    const maybeRefetch = () => {
      if (reloading || now() < thresholdMs) return;
      if (inFlight) return inFlight;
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
    schedule(Math.max(0, thresholdMs - now()) + 25);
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