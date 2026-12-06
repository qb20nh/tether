import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { resolveDailyPublishTarget } from '../../scripts/resolve_daily_publish_target.js';

const primary = { event: 'schedule', schedule: '53 23 * * *' };
const recovery = { event: 'schedule', schedule: '7,37 * * * *' };
const resolve = (time, trigger) => resolveDailyPublishTarget({ nowMs: Date.parse(time), ...trigger });

for (const [name, time, trigger, date] of [
  ['primary prepublishes only in last minute', '2026-12-06T23:59:00Z', primary, '2026-12-07'],
  ['primary before window is not early', '2026-12-06T23:58:59Z', primary, '2026-12-06'],
  ['primary delayed through midnight', '2026-12-07T00:00:00Z', primary, '2026-12-07'],
  ['recovery after both midnight events lost', '2026-12-06T13:37:00Z', recovery, '2026-12-06'],
  ['recovery near midnight does not prepublish', '2026-12-06T23:59:59Z', recovery, '2026-12-06'],
  ['manual recovery at 23h fixes today', '2026-12-06T23:59:59Z', { event: 'workflow_dispatch' }, '2026-12-06'],
  ['year transition', '2026-12-31T23:59:59Z', primary, '2027-01-01'],
  ['leap-day transition', '2028-02-28T23:59:59Z', primary, '2028-02-29'],
]) {
  test(name, () => assert.deepEqual(resolve(time, trigger), {
    publishDate: date,
    publishMs: Date.parse(`${date}T00:00:01Z`),
    currentMs: Date.parse(`${time.slice(0, 10)}T00:00:01Z`),
  }));
}
test('invalid clock rejected', () => assert.throws(() => resolveDailyPublishTarget({ nowMs: NaN }), /Invalid publish clock/));

test('manual CLI emits current and target outputs for the same UTC date', () => {
  const before = new Date().toISOString().slice(0, 10);
  const output = execFileSync(process.execPath, ['scripts/resolve_daily_publish_target.js'], {
    encoding: 'utf8',
    env: { ...process.env, DAILY_EVENT: 'workflow_dispatch', DAILY_SCHEDULE: primary.schedule },
  });
  const after = new Date().toISOString().slice(0, 10);
  const [, date, publishMs, currentMs] = /^publish_date=(\d{4}-\d{2}-\d{2})\npublish_ms=(\d+)\ncurrent_ms=(\d+)\n$/.exec(output);
  assert.ok([before, after].includes(date));
  assert.equal(Number(publishMs), Date.parse(`${date}T00:00:01Z`));
  assert.equal(currentMs, publishMs);
});

test('invalid and out-of-range clocks fail before producing a publish target', () => {
  for (const nowMs of [NaN, Infinity, -Infinity, null, '2026-12-06', 0.5,
    Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, Date.parse('+010000-01-01T00:00:00Z')]) {
    assert.throws(() => resolveDailyPublishTarget({ nowMs }), /Invalid publish clock/);
  }
  assert.throws(() => resolve('9999-12-31T23:59:59.999Z', primary), /outside supported range/);
  assert.equal(resolve('0099-12-31T23:59:59.999Z', primary).publishDate, '0100-01-01');
  assert.equal(resolve('2000-02-29T23:59:59.999Z', primary).publishDate, '2000-03-01');
  assert.equal(resolve('2100-02-28T23:59:59.999Z', primary).publishDate, '2100-03-01');
});
