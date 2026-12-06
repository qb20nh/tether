import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCountdownHms,
  formatDailyDateLabel,
  formatDailyMonthDayLabel,
  utcStartMsFromDateId,
} from '../../src/runtime/daily_timer.js';

test('utcStartMsFromDateId parses valid UTC date ids', () => {
  assert.equal(utcStartMsFromDateId('2026-03-01'), Date.UTC(2026, 2, 1, 0, 0, 0, 0));
  assert.equal(utcStartMsFromDateId('invalid'), null);
});

test('daily date labels are localized using UTC date', () => {
  const date = new Date(Date.UTC(2026, 2, 1, 0, 0, 0, 0));
  const locale = 'ko-KR';
  const expectedFull = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
  const expectedMonthDay = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
  }).format(date);

  assert.equal(formatDailyDateLabel('2026-03-01', locale), expectedFull);
  assert.equal(formatDailyMonthDayLabel('2026-03-01', locale), expectedMonthDay);
});

test('countdown hms uses locale-aware digits', () => {
  const locale = 'ar';
  const format = new Intl.NumberFormat(locale, {
    minimumIntegerDigits: 2,
    useGrouping: false,
  });
  const expected = `${format.format(1)}:${format.format(2)}:${format.format(3)}`;
  assert.equal(formatCountdownHms(3723000, locale), expected);
  assert.equal(formatCountdownHms(0, locale).includes(':'), true);
});

test('UTC parsing rejects impossible dates and supports the full four-digit Gregorian range', () => {
  for (const date of ['2026-02-29', '1900-02-29', '2100-02-29', '2026-04-31',
    '2026-00-01', '2026-13-01', '2026-01-00', '2026-01-32', '2026-1-01',
    '2026-01-01T00:00:00Z', '10000-01-01', '-0001-01-01', null, NaN]) {
    assert.equal(utcStartMsFromDateId(date), null, String(date));
  }
  for (const date of ['0000-02-29', '0099-12-31', '0100-01-01', '1600-02-29',
    '1900-03-01', '2000-02-29', '2024-02-29', '2400-02-29', '9999-12-31']) {
    assert.equal(new Date(utcStartMsFromDateId(date)).toISOString().slice(0, 10), date);
  }
});

test('countdown handles invalid and negative clock differences without NaN', () => {
  for (const value of [NaN, Infinity, -Infinity, -1, -Number.MAX_SAFE_INTEGER, null]) {
    assert.equal(formatCountdownHms(value, 'en-US'), '00:00:00');
  }
  assert.equal(formatCountdownHms(86400000, 'en-US'), '24:00:00');
});
