import assert from 'node:assert/strict';
import test from 'node:test';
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
  }));
}
test('invalid clock rejected', () => assert.throws(() => resolveDailyPublishTarget({ nowMs: NaN }), /Invalid publish clock/));
