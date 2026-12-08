import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDailyPublishWindow } from '../../scripts/resolve_daily_publish_target.js';

for (const [day, dates] of [
  ['2026-12-06', ['2026-12-06', '2026-12-07', '2026-12-08']],
  ['2026-12-31', ['2026-12-31', '2027-01-01', '2027-01-02']],
  ['2028-02-28', ['2028-02-28', '2028-02-29', '2028-03-01']],
  ['2000-02-29', ['2000-02-29', '2000-03-01', '2000-03-02']],
  ['2100-02-28', ['2100-02-28', '2100-03-01', '2100-03-02']],
  ['0099-12-31', ['0099-12-31', '0100-01-01', '0100-01-02']],
]) {
  test('window invariant throughout UTC date ' + day, () => {
    const start = Date.parse(day + 'T00:00:00Z');
    for (const delta of [0, 1, 999, 1000, 43200000, 86399000, 86399999]) {
      assert.deepEqual(resolveDailyPublishWindow({ nowMs: start + delta }), { currentDate: day, dates });
    }
  });
}

test('invalid and out-of-range clocks fail before producing a window', () => {
  for (const nowMs of [NaN, Infinity, -Infinity, null, '2026-12-06', 0.5,
    Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, Date.parse('+010000-01-01T00:00:00Z')]) {
    assert.throws(() => resolveDailyPublishWindow({ nowMs }), /Invalid publish clock/);
  }
  for (const day of ['9999-12-29', '9999-12-30', '9999-12-31']) {
    assert.throws(() => resolveDailyPublishWindow({ nowMs: Date.parse(day + 'T00:00:00Z') }), /outside supported range/);
  }
  assert.equal(resolveDailyPublishWindow({nowMs: Date.parse('9999-12-28T00:00:00Z')}).dates.at(-1), '9999-12-30');
});

test('window is bounded by pool size', () => {
  const nowMs = Date.parse('2026-12-06T00:00:00Z');
  for (const maxSlots of [1, 2, 3, 30000]) {
    assert.equal(resolveDailyPublishWindow({ nowMs, maxSlots }).dates.length, Math.min(3, maxSlots));
  }
  for (const maxSlots of [0, -1, 1.5, NaN, Infinity, '3']) {
    assert.throws(() => resolveDailyPublishWindow({ nowMs, maxSlots }), /Invalid pool size/);
  }
});
