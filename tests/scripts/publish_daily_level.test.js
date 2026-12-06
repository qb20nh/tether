import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { publishDailyLevel } from '../../scripts/publish_daily_level.js';
import { resolveDailyPublishTarget } from '../../scripts/resolve_daily_publish_target.js';

const writeJson = (filePath, value) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const createFixture = () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-publish-test-'));

  const manifestFile = path.join(tmpDir, 'daily_pool_manifest.json');
  const overridesFile = path.join(tmpDir, 'daily_overrides.bin.gz');
  const historyFile = path.join(tmpDir, 'daily', 'history.json');
  const todayFile = path.join(tmpDir, 'daily', 'today.json');

  writeJson(manifestFile, {
    schemaVersion: 1,
    poolVersion: 'test-v1',
    epochUtcDate: '2026-01-01',
    maxSlots: 2,
    baseVariantId: 0,
  });

  fs.writeFileSync(overridesFile, gzipSync(Buffer.from([0x44, 0x01, 0x01]), { level: 9 }));

  writeJson(historyFile, {
    schemaVersion: 1,
    entries: [],
  });

  return {
    tmpDir,
    manifestFile,
    overridesFile,
    historyFile,
    todayFile,
  };
};

const writeFixtureHistory = (historyFile, entries) => {
  writeJson(historyFile, {
    schemaVersion: 1,
    entries,
  });
};

test('publish_daily_level emits today payload and appends history', () => {
  const fx = createFixture();
  const nowMs = Date.UTC(2026, 0, 1, 0, 0, 5);
  const summary = publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs,
    dailySecret: 'test-secret',
  });

  const today = JSON.parse(fs.readFileSync(fx.todayFile, 'utf8'));
  const history = JSON.parse(fs.readFileSync(fx.historyFile, 'utf8'));

  assert.equal(summary.ok, true);
  assert.equal(summary.preservedExistingDaily, false);
  assert.equal(today.dailyId, '2026-01-01');
  assert.equal(Number.isInteger(today.dailySlot), true);
  assert.equal(Array.isArray(today.level.grid), true);
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].dailyId, '2026-01-01');
});

test('publish_daily_level keeps publishing past maxSlots by evicting oldest history', () => {
  const fx = createFixture();
  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: Date.UTC(2026, 0, 1, 0, 0, 1),
    dailySecret: 'test-secret',
  });
  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: Date.UTC(2026, 0, 2, 0, 0, 1),
    dailySecret: 'test-secret',
  });
  const summary = publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: Date.UTC(2026, 0, 3, 0, 0, 1),
    dailySecret: 'test-secret',
  });

  const history = JSON.parse(fs.readFileSync(fx.historyFile, 'utf8'));
  assert.equal(summary.ok, true);
  assert.equal(summary.dailyId, '2026-01-03');
  assert.equal(history.entries.length, 2);
  assert.equal(history.entries.some((entry) => entry.dailyId === '2026-01-01'), false);
  assert.equal(history.entries.some((entry) => entry.dailyId === '2026-01-02'), true);
  assert.equal(history.entries.some((entry) => entry.dailyId === '2026-01-03'), true);
});

test('publish_daily_level is idempotent within the same UTC day', () => {
  const fx = createFixture();
  const firstNowMs = Date.UTC(2026, 0, 1, 0, 0, 5);
  const secondNowMs = Date.UTC(2026, 0, 1, 12, 34, 56);

  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: firstNowMs,
    dailySecret: 'test-secret',
  });

  const firstTodayRaw = fs.readFileSync(fx.todayFile, 'utf8');
  const firstToday = JSON.parse(firstTodayRaw);

  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: secondNowMs,
    dailySecret: 'test-secret',
  });

  const secondTodayRaw = fs.readFileSync(fx.todayFile, 'utf8');
  const secondToday = JSON.parse(secondTodayRaw);
  const history = JSON.parse(fs.readFileSync(fx.historyFile, 'utf8'));

  assert.equal(secondToday.generatedAtUtcMs, firstToday.generatedAtUtcMs);
  assert.equal(secondTodayRaw, firstTodayRaw);
  assert.equal(history.entries.length, 1);
});

test('publish_daily_level preserves existing daily when artifacts drift mid-day', () => {
  const fx = createFixture();
  const firstNowMs = Date.UTC(2026, 0, 1, 0, 0, 5);
  const secondNowMs = Date.UTC(2026, 0, 1, 12, 34, 56);

  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: firstNowMs,
    dailySecret: 'test-secret',
  });

  const firstTodayRaw = fs.readFileSync(fx.todayFile, 'utf8');
  const firstHistoryRaw = fs.readFileSync(fx.historyFile, 'utf8');

  fs.writeFileSync(fx.overridesFile, Buffer.from('corrupt'));
  const manifest = JSON.parse(fs.readFileSync(fx.manifestFile, 'utf8'));
  manifest.poolVersion = 'test-v2';
  writeJson(fx.manifestFile, manifest);

  const summary = publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: secondNowMs,
    dailySecret: 'test-secret',
  });

  const secondTodayRaw = fs.readFileSync(fx.todayFile, 'utf8');
  const secondHistoryRaw = fs.readFileSync(fx.historyFile, 'utf8');

  assert.equal(summary.ok, true);
  assert.equal(summary.preservedExistingDaily, true);
  assert.equal(secondTodayRaw, firstTodayRaw);
  assert.equal(secondHistoryRaw, firstHistoryRaw);
});

test('publish_daily_level trims history to manifest maxSlots', () => {
  const fx = createFixture();
  const manifest = JSON.parse(fs.readFileSync(fx.manifestFile, 'utf8'));
  manifest.maxSlots = 5;
  writeJson(fx.manifestFile, manifest);

  writeFixtureHistory(fx.historyFile, [
    {
      dailyId: '2025-12-27',
      dailySlot: 101,
      canonicalKey: 'key-101',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2025, 11, 27),
    },
    {
      dailyId: '2025-12-28',
      dailySlot: 102,
      canonicalKey: 'key-102',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2025, 11, 28),
    },
    {
      dailyId: '2025-12-29',
      dailySlot: 103,
      canonicalKey: 'key-103',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2025, 11, 29),
    },
    {
      dailyId: '2025-12-30',
      dailySlot: 104,
      canonicalKey: 'key-104',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2025, 11, 30),
    },
    {
      dailyId: '2025-12-31',
      dailySlot: 105,
      canonicalKey: 'key-105',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2025, 11, 31),
    },
  ]);

  const nowMs = Date.UTC(2026, 0, 1, 0, 0, 5);
  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs,
    dailySecret: 'test-secret',
  });

  const history = JSON.parse(fs.readFileSync(fx.historyFile, 'utf8'));
  assert.equal(history.entries.length, 5);
  assert.equal(history.entries.some((entry) => entry.dailyId === '2025-12-27'), false);
  assert.equal(history.entries.some((entry) => entry.dailyId === '2026-01-01'), true);
});

test('publish_daily_level evicts the oldest entry even when history is unsorted on disk', () => {
  const fx = createFixture();
  writeFixtureHistory(fx.historyFile, [
    {
      dailyId: '2026-01-02',
      dailySlot: 2,
      canonicalKey: 'key-2',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2026, 0, 2),
    },
    {
      dailyId: '2026-01-01',
      dailySlot: 1,
      canonicalKey: 'key-1',
      poolVersion: 'test-v1',
      publishedAtUtcMs: Date.UTC(2026, 0, 1),
    },
  ]);

  publishDailyLevel({
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    nowMs: Date.UTC(2026, 0, 3, 0, 0, 1),
    dailySecret: 'test-secret',
  });

  const history = JSON.parse(fs.readFileSync(fx.historyFile, 'utf8'));
  assert.deepEqual(
    history.entries.map((entry) => entry.dailyId),
    ['2026-01-02', '2026-01-03'],
  );
});

test('dated payload survives later publication and old replay cannot roll back today', () => {
  const fx = createFixture();
  const publish = (day) => publishDailyLevel({
    ...fx, nowMs: Date.UTC(2026, 0, day, 0, 0, 1), dailySecret: 'test-secret',
  });
  publish(1);
  const day1 = path.join(path.dirname(fx.todayFile), '2026-01-01.json');
  const first = fs.readFileSync(day1, 'utf8');
  publish(2);
  const newer = fs.readFileSync(fx.todayFile, 'utf8');
  assert.equal(fs.readFileSync(day1, 'utf8'), first);
  const preserved = publish(1);
  assert.equal(preserved.preservedExistingDaily, true);
  assert.equal(fs.readFileSync(fx.todayFile, 'utf8'), newer);
  assert.equal(fs.readFileSync(day1, 'utf8'), first);
});

test('migration backfills an existing legacy today payload without regeneration', () => {
  const fx = createFixture();
  const opts = { ...fx, nowMs: Date.UTC(2026, 0, 1, 0, 0, 1), dailySecret: 'test-secret' };
  publishDailyLevel(opts);
  const dated = path.join(path.dirname(fx.todayFile), '2026-01-01.json');
  const legacy = fs.readFileSync(fx.todayFile, 'utf8');
  fs.unlinkSync(dated);
  fs.writeFileSync(fx.overridesFile, Buffer.from('corrupt'));
  const preserved = publishDailyLevel(opts);
  assert.equal(preserved.preservedExistingDaily, true);
  assert.equal(fs.readFileSync(dated, 'utf8'), legacy);
});

test('immutable dated payload conflict fails without overwriting existing files', () => {
  const fx = createFixture();
  const opts = { ...fx, nowMs: Date.UTC(2026, 0, 1, 0, 0, 1), dailySecret: 'test-secret' };
  publishDailyLevel(opts);
  const dated = path.join(path.dirname(fx.todayFile), '2026-01-01.json');
  const corrupted = JSON.parse(fs.readFileSync(dated, 'utf8'));
  corrupted.canonicalKey = 'different';
  writeJson(dated, corrupted);
  const before = fs.readFileSync(dated, 'utf8');
  assert.throws(() => publishDailyLevel(opts), /History conflict/);
  assert.equal(fs.readFileSync(dated, 'utf8'), before);
});

test('previous legacy payload must match original history before immutable backfill', () => {
  const fx = createFixture();
  const publish = (day) => publishDailyLevel({
    ...fx, nowMs: Date.UTC(2026, 0, day, 0, 0, 1), dailySecret: 'test-secret',
  });
  publish(1);
  const dated = path.join(path.dirname(fx.todayFile), '2026-01-01.json');
  const original = JSON.parse(fs.readFileSync(fx.todayFile, 'utf8'));
  fs.unlinkSync(dated);
  writeJson(fx.todayFile, { ...original, canonicalKey: 'mistaken-legacy-key' });
  const before = fs.readFileSync(fx.historyFile, 'utf8');
  assert.throws(() => publish(2), /previous daily payload does not match history/);
  assert.equal(fs.existsSync(dated), false);
  assert.equal(fs.existsSync(path.join(path.dirname(fx.todayFile), '2026-01-02.json')), false);
  assert.equal(fs.readFileSync(fx.historyFile, 'utf8'), before);

  // A valid legacy payload can still be backfilled during migration.
  writeJson(fx.todayFile, original);
  publish(2);
  assert.deepEqual(JSON.parse(fs.readFileSync(dated, 'utf8')), original);
});

test('invalid previous legacy payload is not silently overwritten', () => {
  const fx = createFixture();
  const publish = (day) => publishDailyLevel({
    ...fx, nowMs: Date.UTC(2026, 0, day, 0, 0, 1), dailySecret: 'test-secret',
  });
  publish(1);
  writeJson(fx.todayFile, { dailyId: '2026-01-01' });
  const before = fs.readFileSync(fx.todayFile, 'utf8');
  assert.throws(() => publish(2), /Invalid previous daily payload/);
  assert.equal(fs.readFileSync(fx.todayFile, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(path.dirname(fx.todayFile), '2026-01-02.json')), false);
});


test('a primary recovered at 23:59 publishes a missing current date before tomorrow', () => {
  const fx = createFixture();
  const options = {
    manifestFile: fx.manifestFile,
    overridesFile: fx.overridesFile,
    historyFile: fx.historyFile,
    todayFile: fx.todayFile,
    dailySecret: 'test-secret',
  };
  const target = resolveDailyPublishTarget({
    nowMs: Date.UTC(2026, 0, 1, 23, 59),
    event: 'schedule',
    schedule: '53 23 * * *',
  });
  const first = publishDailyLevel({ ...options, nowMs: target.currentMs });
  const second = publishDailyLevel({ ...options, nowMs: target.publishMs });
  assert.equal(first.dailyId, '2026-01-01');
  assert.equal(second.dailyId, '2026-01-02');
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const dated = (day) => path.join(path.dirname(fx.todayFile), day + '.json');
  assert.equal(read(dated(first.dailyId)).dailyId, first.dailyId);
  assert.deepEqual(read(dated(second.dailyId)), read(fx.todayFile));
  assert.equal(read(fx.historyFile).entries.length, 2);
  assert.equal(publishDailyLevel({ ...options, nowMs: target.currentMs }).preservedExistingDaily, true);
  assert.equal(publishDailyLevel({ ...options, nowMs: target.publishMs }).preservedExistingDaily, true);
  assert.deepEqual(read(dated(second.dailyId)), read(fx.todayFile));
});


test('publisher rejects invalid explicit clocks without writing daily files', () => {
  const fx = createFixture();
  for (const nowMs of [NaN, Infinity, -Infinity, 0.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => publishDailyLevel({ ...fx, nowMs, dailySecret: 'test-secret' }), /Invalid publish clock/);
  }
  assert.equal(fs.existsSync(fx.todayFile), false);
});
