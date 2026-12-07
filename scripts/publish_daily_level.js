#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveDailyPublishWindow } from './resolve_daily_publish_target.js';
import {
  DAILY_OVERRIDES_REPO_FILE,
  DAILY_POOL_MANIFEST_REPO_FILE,
  PUBLIC_DAILY_HISTORY_REPO_FILE,
  PUBLIC_DAILY_PAYLOAD_REPO_FILE,
} from '../src/shared/paths.js';
import {
  DAILY_POOL_BASE_VARIANT_ID,
  DAILY_POOL_MAX_SLOTS,
  addUtcDaysToDateId,
  buildSecretPermutation,
  computeDayOrdinal,
  materializeDailyLevelForSlot,
  readDailyOverridesGzipFile,
  replayWitnessAndValidate,
  toDailyPayloadLevel,
  utcDateIdFromMs,
  utcStartMsFromDateId,
} from './daily_pool_tools.js';
import {
  DAILY_HISTORY_SCHEMA_VERSION,
  DAILY_PAYLOAD_SCHEMA_VERSION,
  normalizeDailyHistory,
  normalizeDailyHistoryEntry,
  normalizeDailyPayload,
  normalizeDailyPayloadHeader,
} from '../src/shared/daily_payload_schema.js';
import {
  parsePositiveInt,
  readJsonFile,
  readRequiredArgValue,
  writeJsonFile,
} from './lib/cli_utils.js';

const DEFAULTS = {
  manifestFile: path.resolve(process.cwd(), DAILY_POOL_MANIFEST_REPO_FILE),
  overridesFile: path.resolve(process.cwd(), DAILY_OVERRIDES_REPO_FILE),
  historyFile: path.resolve(process.cwd(), PUBLIC_DAILY_HISTORY_REPO_FILE),
  todayFile: path.resolve(process.cwd(), PUBLIC_DAILY_PAYLOAD_REPO_FILE),
  nowMs: null,
  dailySecret: null,
  json: false,
  window: false,
  updateToday: true,
};

const parseArgs = (argv) => {
  const opts = { ...DEFAULTS };

  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    let nextArgIndex = index + 1;
    const nextValue = () => {
      const result = readRequiredArgValue(argv, index, arg);
      nextArgIndex = result.nextIndex + 1;
      return result.value;
    };

    if (arg === '--manifest') opts.manifestFile = path.resolve(process.cwd(), nextValue());
    else if (arg === '--overrides') opts.overridesFile = path.resolve(process.cwd(), nextValue());
    else if (arg === '--history') opts.historyFile = path.resolve(process.cwd(), nextValue());
    else if (arg === '--today') opts.todayFile = path.resolve(process.cwd(), nextValue());
    else if (arg === '--now-ms') {
      opts.nowMs = parsePositiveInt('--now-ms', nextValue());
    }
    else if (arg === '--json') opts.json = true;
    else if (arg === '--window') opts.window = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage:',
          '  node scripts/publish_daily_level.js [options]',
          '',
          'Options:',
          `  --manifest <path>       Daily pool manifest path (default: ${DEFAULTS.manifestFile})`,
          `  --overrides <path>      Daily override payload path (default: ${DEFAULTS.overridesFile})`,
          `  --history <path>        Daily history ledger path (default: ${DEFAULTS.historyFile})`,
          `  --today <path>          Today's payload output path (default: ${DEFAULTS.todayFile})`,
          '  --now-ms <epochMs>      Override current time for testing',
          '  --window                Prepare current and next two UTC dates',
          '  --json                  Emit JSON summary',
          '  --help                  Show this help',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }

    index = nextArgIndex;
  }

  return opts;
};

const sortHistoryEntriesByDailyId = (entries = []) =>
  [...entries].sort((a, b) => a.dailyId.localeCompare(b.dailyId));

const trimHistoryEntries = (entries = [], maxEntries = DAILY_POOL_MAX_SLOTS) => {
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) return [];
  if (entries.length <= maxEntries) return entries;
  return entries.slice(entries.length - maxEntries);
};

const pruneHistoryForAppend = (entries = [], {
  maxEntries = DAILY_POOL_MAX_SLOTS,
  dailyId = '',
  dailySlot = -1,
  canonicalKey = '',
} = {}) => {
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) return [];
  const out = [...entries];
  const hasCollision = () => out.some((entry) => (
    entry.dailyId !== dailyId
    && (entry.dailySlot === dailySlot || entry.canonicalKey === canonicalKey)
  ));

  // Bounded prune loop: at most the original entry count, so it cannot spin forever.
  for (let i = 0, limit = out.length; i < limit; i += 1) {
    if (out.length === 0) break;
    if (out.length < maxEntries && !hasCollision()) break;
    out.shift();
  }

  return out;
};

const datedPayloadFile = (todayFile, dailyId) =>
  path.join(path.dirname(todayFile), `${dailyId}.json`);

const samePayload = (left, right) =>
  JSON.stringify(normalizeDailyPayload(left)) === JSON.stringify(normalizeDailyPayload(right));

const matchesHistory = (payload, entry) => Boolean(
  payload && entry
  && payload.dailyId === entry.dailyId
  && payload.dailySlot === entry.dailySlot
  && payload.canonicalKey === entry.canonicalKey
  && payload.poolVersion === entry.poolVersion
);

const readPreservedExistingDailySummary = ({
  todayEntry, todayFile, dailyId, historyLength, updateToday,
}) => {
  const datedFile = datedPayloadFile(todayFile, dailyId);
  const datedExists = fs.existsSync(datedFile);
  const datedRaw = readJsonFile(datedFile, null);
  const legacyRaw = readJsonFile(todayFile, null);
  const dated = normalizeDailyPayload(datedRaw);
  const legacy = normalizeDailyPayload(legacyRaw);
  if (fs.existsSync(todayFile) && !legacy) throw new Error('Invalid previous daily payload');
  if (!datedExists && !todayEntry) return null;

  // Existing immutable dated data must match the ledger. A retry may
  // backfill legacy today.json, but must never overwrite a newer date.
  const preserved = dated ?? (legacy?.dailyId === dailyId ? legacy : null);
  if (!matchesHistory(preserved, todayEntry)
    || (datedExists && !dated)
    || (legacy?.dailyId === dailyId && !samePayload(preserved, legacy))) {
    throw new Error(`History conflict for ${dailyId}: existing daily payload does not match history entry`);
  }
  if (!datedExists) writeJsonFile(datedFile, preserved);
  const promote = updateToday && (!legacy || legacy.dailyId < dailyId);
  if (promote) writeJsonFile(todayFile, preserved);

  return {
    ok: true,
    preservedExistingDaily: true,
    dailyId,
    dailySlot: todayEntry.dailySlot,
    canonicalKey: todayEntry.canonicalKey,
    ordinal: null,
    wroteTodayFile: promote ? todayFile : null,
    wroteHistoryFile: null,
    wroteDatedFile: datedExists ? null : datedFile,
    historyLength,
  };
};

const resolveStableGeneratedAtUtcMs = ({
  existingTodayPayload,
  dailyId,
  dailySlot,
  canonicalKey,
  nowMs,
}) => (
  existingTodayPayload?.dailyId === dailyId
    && existingTodayPayload.dailySlot === dailySlot
    && existingTodayPayload.canonicalKey === canonicalKey
    && existingTodayPayload.generatedAtUtcMs > 0
    ? existingTodayPayload.generatedAtUtcMs
    : nowMs
);

export const publishDailyLevel = (rawOptions = {}) => {
  const opts = { ...DEFAULTS, ...rawOptions };

  const nowMs = opts.nowMs ?? Date.now();
  const dailyId = utcDateIdFromMs(nowMs);
  if (!dailyId) throw new Error('Invalid publish clock');
  const manifest = readJsonFile(opts.manifestFile);
  const maxSlots = Number.isInteger(manifest?.maxSlots) ? manifest.maxSlots : DAILY_POOL_MAX_SLOTS;
  if (!Number.isInteger(maxSlots) || maxSlots <= 0) {
    throw new Error(`Invalid maxSlots in manifest: ${manifest?.maxSlots}`);
  }
  const baseVariantId = Number.isInteger(manifest?.baseVariantId)
    ? manifest.baseVariantId
    : DAILY_POOL_BASE_VARIANT_ID;
  const history = normalizeDailyHistory(
    readJsonFile(opts.historyFile, { schemaVersion: DAILY_HISTORY_SCHEMA_VERSION, entries: [] }),
    { schemaVersion: DAILY_HISTORY_SCHEMA_VERSION },
  );
  const originalHistoryEntries = history.entries;
  history.entries = trimHistoryEntries(
    sortHistoryEntriesByDailyId(history.entries),
    maxSlots,
  );
  // Preserve published dates against the original ledger, even if the pool's
  // configured size has been reduced since the last successful window.
  const todayEntry = originalHistoryEntries.find((entry) => entry.dailyId === dailyId);
  const preservedExistingDailySummary = readPreservedExistingDailySummary({
    todayEntry,
    todayFile: opts.todayFile,
    dailyId,
    historyLength: history.entries.length,
    updateToday: opts.updateToday,
  });
  if (preservedExistingDailySummary) return preservedExistingDailySummary;

  const previousPayload = normalizeDailyPayload(readJsonFile(opts.todayFile, null));
  if (fs.existsSync(opts.todayFile) && !previousPayload) throw new Error('Invalid previous daily payload');
  if (previousPayload && previousPayload.dailyId !== dailyId
    && !matchesHistory(previousPayload, originalHistoryEntries.find((entry) => entry.dailyId === previousPayload.dailyId))) {
    throw new Error(`History conflict for ${previousPayload.dailyId}: previous daily payload does not match history entry`);
  }
  if (history.entries.some((entry) => entry.dailyId > dailyId)
    || (previousPayload && previousPayload.dailyId > dailyId)) {
    throw new Error(`Refusing to regenerate an older daily payload for ${dailyId}`);
  }

  const dailySecret = typeof opts.dailySecret === 'string' && opts.dailySecret.length > 0
    ? opts.dailySecret
    : process.env.DAILY_SECRET;
  if (typeof dailySecret !== 'string' || dailySecret.length === 0) {
    throw new Error('DAILY_SECRET is required');
  }

  const ordinal = computeDayOrdinal(dailyId, manifest.epochUtcDate);

  if (ordinal < 0) {
    throw new Error(`Current date ${dailyId} is before pool epoch ${manifest.epochUtcDate}`);
  }
  const slotOrdinal = ordinal % maxSlots;

  const permutation = buildSecretPermutation(
    dailySecret,
    maxSlots,
    `tether|daily|perm|${manifest.poolVersion}|${manifest.epochUtcDate}`,
  );
  const dailySlot = permutation[slotOrdinal];

  const overrides = readDailyOverridesGzipFile(opts.overridesFile);
  const materialized = materializeDailyLevelForSlot(dailySlot, overrides, baseVariantId);

  if (!replayWitnessAndValidate(materialized.level)) {
    throw new Error(`Daily slot ${dailySlot} failed witness solvability check`);
  }

  history.entries = pruneHistoryForAppend(history.entries, {
    maxEntries: maxSlots,
    dailyId,
    dailySlot,
    canonicalKey: materialized.canonicalKey,
  });

  const existingTodayPayload = normalizeDailyPayloadHeader(readJsonFile(opts.todayFile, null));
  const stableGeneratedAtUtcMs = resolveStableGeneratedAtUtcMs({
    existingTodayPayload,
    dailyId,
    dailySlot,
    canonicalKey: materialized.canonicalKey,
    nowMs,
  });

  const tomorrowId = addUtcDaysToDateId(dailyId, 1);
  const payload = normalizeDailyPayload({
    schemaVersion: DAILY_PAYLOAD_SCHEMA_VERSION,
    poolVersion: String(manifest.poolVersion || ''),
    dailyId,
    dailySlot,
    canonicalKey: materialized.canonicalKey,
    generatedAtUtcMs: stableGeneratedAtUtcMs,
    hardInvalidateAtUtcMs: utcStartMsFromDateId(tomorrowId),
    level: toDailyPayloadLevel(materialized.level, dailyId),
  });
  if (!payload) {
    throw new Error(`Generated invalid daily payload for ${dailyId}`);
  }

  const historyEntry = normalizeDailyHistoryEntry({
    dailyId,
    dailySlot,
    canonicalKey: materialized.canonicalKey,
    poolVersion: String(manifest.poolVersion || ''),
    publishedAtUtcMs: stableGeneratedAtUtcMs,
  });
  if (!historyEntry) {
    throw new Error(`Generated invalid daily history entry for ${dailyId}`);
  }
  history.entries.push(historyEntry);
  history.entries = trimHistoryEntries(
    sortHistoryEntriesByDailyId(history.entries),
    maxSlots,
  );

  const datedFile = datedPayloadFile(opts.todayFile, dailyId);
  // Git publishes the dated file, legacy pointer and history together.
  // Fill the previous day's dated file when upgrading from the legacy format.
  if (previousPayload && previousPayload.dailyId !== dailyId) {
    const previousFile = datedPayloadFile(opts.todayFile, previousPayload.dailyId);
    const previousDated = readJsonFile(previousFile, null);
    const previousExists = fs.existsSync(previousFile);
    if (previousExists && !samePayload(previousDated, previousPayload)) {
      throw new Error(`Immutable daily conflict for ${previousPayload.dailyId}`);
    }
    if (!previousExists) writeJsonFile(previousFile, previousPayload);
  }
  writeJsonFile(datedFile, payload);
  if (opts.updateToday) writeJsonFile(opts.todayFile, payload);
  writeJsonFile(opts.historyFile, history);

  return {
    ok: true,
    preservedExistingDaily: false,
    dailyId,
    dailySlot,
    canonicalKey: materialized.canonicalKey,
    ordinal,
    wroteTodayFile: opts.updateToday ? opts.todayFile : null,
    wroteDatedFile: datedFile,
    wroteHistoryFile: opts.historyFile,
    historyLength: history.entries.length,
  };
};

// A rolling 48-hour publication reserve decouples day selection from cron.
// Only the current day's legacy pointer advances; future dated files are public.
export const publishDailyWindow = (rawOptions = {}) => {
  const opts = { ...DEFAULTS, ...rawOptions };
  const maxSlots = readJsonFile(opts.manifestFile)?.maxSlots ?? DAILY_POOL_MAX_SLOTS;
  const { currentDate, dates } = resolveDailyPublishWindow({ nowMs: opts.nowMs ?? Date.now(), maxSlots });
  const summaries = dates.map((id, index) => publishDailyLevel({
    ...opts, nowMs: utcStartMsFromDateId(id) + 1000, updateToday: index === 0,
  }));
  return { ok: true, currentDate, dates, summaries };
};

const runCli = () => {
  const opts = parseArgs(process.argv.slice(2));
  const summary = (opts.window ? publishDailyWindow : publishDailyLevel)({
    ...opts,
    dailySecret: process.env.DAILY_SECRET,
  });

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else if (opts.window) {
    console.log(`Prepared daily window: ${summary.dates.join(', ')}`);
  } else {
    console.log(`Published daily payload for ${summary.dailyId} (slot ${summary.dailySlot})`);
  }
};

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  try {
    runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
