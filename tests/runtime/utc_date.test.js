import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUtcDateIdStartMs, utcDateIdFromMs } from '../../src/shared/utc_date.js';

const DAY_MS = 86400000;
const daysBeforeYear = (year) => 365 * year
  + Math.floor((year + 3) / 4) - Math.floor((year + 99) / 100) + Math.floor((year + 399) / 400);
const epoch = daysBeforeYear(1970);
const dateId = (year, month, day) => [String(year).padStart(4, '0'),
  String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');

test('every date in a complete 400-year Gregorian cycle round-trips against integer arithmetic', () => {
  let checked = 0;
  for (let year = 1600; year < 2000; year += 1) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let offset = daysBeforeYear(year) - epoch;
    for (let month = 1; month <= 12; month += 1) {
      for (let day = 1; day <= 31; day += 1) {
        const id = dateId(year, month, day);
        if (day > monthLengths[month - 1]) {
          assert.equal(parseUtcDateIdStartMs(id), null, id);
          continue;
        }
        const ms = (offset + day - 1) * DAY_MS;
        assert.equal(parseUtcDateIdStartMs(id), ms, id);
        assert.equal(utcDateIdFromMs(ms), id);
        assert.equal(utcDateIdFromMs(ms + DAY_MS - 1), id);
        checked += 1;
      }
      offset += monthLengths[month - 1];
    }
  }
  assert.equal(checked, 146097);
});

test('changing host time zone cannot change the UTC daily identifier across DST and date-line shifts', () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ['UTC', 'America/New_York', 'Europe/Berlin', 'Australia/Lord_Howe',
      'Pacific/Apia', 'Pacific/Kiritimati', 'Etc/GMT+12', 'Asia/Kathmandu', 'Asia/Seoul']) {
      process.env.TZ = zone;
      for (const stamp of ['2016-12-31T23:59:59.999Z', '2017-01-01T00:00:00Z',
        '2011-12-30T09:59:59Z', '2011-12-30T10:00:00Z', '2026-03-08T06:59:59Z',
        '2026-03-08T07:00:00Z', '2026-11-01T05:59:59Z', '2026-11-01T06:00:00Z',
        '2026-03-29T00:59:59Z', '2026-03-29T01:00:00Z', '2038-01-19T03:14:08Z']) {
        assert.equal(utcDateIdFromMs(Date.parse(stamp)), stamp.slice(0, 10), zone);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
