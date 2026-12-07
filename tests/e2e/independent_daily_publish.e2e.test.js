import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5174/';
const RAW_ROOT = 'https://raw.githubusercontent.com/qb20nh/tether/main/public/daily/';
const DAY = 86400000;
const dayStart = (id) => Date.parse(`${id}T00:00:00Z`);
const dateId = (ms) => new Date(ms).toISOString().slice(0, 10);
const source = JSON.parse(fs.readFileSync(new URL('../../public/daily/today.json', import.meta.url), 'utf8'));
const payloadFor = (id, canonicalKey = source.canonicalKey) => ({
  ...source,
  dailyId: id,
  canonicalKey,
  generatedAtUtcMs: dayStart(id) + 1000,
  hardInvalidateAtUtcMs: dayStart(id) + DAY,
  level: { ...source.level, name: `Daily ${id}` },
});
const today = source.dailyId;
const yesterday = dateId(dayStart(today) - DAY);
const tomorrow = dateId(dayStart(today) + DAY);
const fulfill = (route, payload) => route.fulfill({
  status: payload ? 200 : 404,
  headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
  body: payload ? JSON.stringify(payload) : 'Not found',
});
const cachePayloads = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('tether-daily-payload-v1', 1);
  request.onerror = reject;
  request.onupgradeneeded = () => request.result.createObjectStore('payloads');
  request.onsuccess = () => {
    const db = request.result;
    const query = db.transaction('payloads', 'readonly').objectStore('payloads').getAll();
    query.onerror = reject;
    query.onsuccess = () => { db.close(); resolve(query.result); };
  };
}));
const installClock = (context) => context.addInitScript(({ ms }) => {
  const RealDate = Date;
  let current = Number(localStorage.getItem('__tetherTestClock')) || ms;
  class MockDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [current])); }
    static now() { return current; }
  }
  globalThis.Date = MockDate;
  globalThis.setTestClock = (value) => {
    current = value;
    localStorage.setItem('__tetherTestClock', String(value));
  };
}, { ms: dayStart(today) + 1000 });

const withBrowser = (run) => async (t) => {
  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({
      headless: true,
      ...(process.env.E2E_CHROMIUM_EXECUTABLE ? { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE } : {}),
    });
  } catch (error) {
    t.skip(`chromium unavailable: ${error.message}`);
    return;
  }
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
};

const newClockContext = async (browser) => {
  const context = await browser.newContext();
  await installClock(context);
  return context;
};

test('production daily remains independent of Pages and persists an immutable cache', withBrowser(async (browser) => {
  const context = await newClockContext(browser);
  let nextAvailable = false;
  let requests = 0;
  await context.route('**/daily/today.json*', (route) => fulfill(route, payloadFor(yesterday)));
  await context.route(RAW_ROOT + '**', (route) => {
    requests += 1;
    assert.equal(route.request().headers()['x-bypass-cache'], undefined);
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const data = name === `${today}.json` ? payloadFor(today)
      : name === `${tomorrow}.json` && nextAvailable ? payloadFor(tomorrow, 'next-day-test') : null;
    return fulfill(route, data);
  });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.waitForSelector('#levelSel:not(.bootShellSelect)');
  assert.ok((await cachePayloads(page)).some((p) => p.dailyId === today));
  assert.ok(requests >= 1);
  const before = requests;
  await page.reload();
  await page.waitForSelector('#levelSel:not(.bootShellSelect)');
  assert.equal(requests, before);
  assert.ok((await cachePayloads(page)).some((p) => p.dailyId === today));

  await page.evaluate((ms) => setTestClock(ms), dayStart(tomorrow) + 1000);
  await page.reload();
  await page.waitForSelector('#levelSel:not(.bootShellSelect)');
  assert.ok(!(await cachePayloads(page)).some((p) => p.dailyId === tomorrow));
  nextAvailable = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(async (expected) => new Promise((resolve) => {
    const request = indexedDB.open('tether-daily-payload-v1', 1);
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      const query = db.transaction('payloads', 'readonly').objectStore('payloads').getAll();
      query.onsuccess = () => { db.close(); resolve(query.result.some((p) => p.dailyId === expected)); };
      query.onerror = () => resolve(false);
    };
  }), tomorrow, { timeout: 10000 });
  await context.close();

  // Separate tabs share IndexedDB, and even conflicting in-flight responses
  // must not replace the first accepted daily payload.
  const concurrent = await newClockContext(browser);
  const firstPage = await concurrent.newPage();
  const secondPage = await concurrent.newPage();
  let releaseFirst, releaseSecond;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  let firstRequested, secondRequested;
  const firstReady = new Promise((resolve) => { firstRequested = resolve; });
  const secondReady = new Promise((resolve) => { secondRequested = resolve; });
  await concurrent.route(RAW_ROOT + '**', async (route) => {
    if (route.request().frame().page() === firstPage) {
      firstRequested();
      await firstGate;
      return fulfill(route, payloadFor(today, 'first'));
    }
    secondRequested();
    await secondGate;
    return fulfill(route, payloadFor(today, 'second'));
  });
  await Promise.all([
    firstPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' }),
    secondPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' }),
  ]);
  await Promise.all([firstReady, secondReady]);
  releaseFirst();
  await firstPage.waitForSelector('#levelSel:not(.bootShellSelect)');
  releaseSecond();
  await secondPage.waitForSelector('#levelSel:not(.bootShellSelect)');
  assert.deepEqual((await cachePayloads(firstPage)).map((p) => p.canonicalKey), ['first']);
  assert.deepEqual((await cachePayloads(secondPage)).map((p) => p.canonicalKey), ['first']);
  await concurrent.close();
}));

test('production client remains UTC-based across live timezone and wall-clock date changes', withBrowser(async (browser) => {
  const context = await newClockContext(browser);
  let requests = 0;
  await context.route(RAW_ROOT + '**', (route) => {
    requests += 1;
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const id = [yesterday, today, tomorrow].find((date) => name === date + '.json');
    return fulfill(route, id ? payloadFor(id) : null);
  });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.waitForSelector('#levelSel:not(.bootShellSelect)');
  const cdp = await context.newCDPSession(page);
  const before = requests;
  for (const timezoneId of ['Asia/Seoul', 'Pacific/Kiritimati', 'Pacific/Honolulu', 'America/New_York', 'Europe/Berlin']) {
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: '' });
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId });
    assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), timezoneId);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    assert.equal(requests, before);
    assert.ok((await cachePayloads(page)).some((p) => p.dailyId === today));
  }
  // The future file is available before midnight; the UI must not expose it.
  await page.evaluate((ms) => setTestClock(ms), dayStart(tomorrow) - 1);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.equal(requests, before);
  assert.ok(!(await cachePayloads(page)).some((p) => p.dailyId === tomorrow));
  for (const date of [tomorrow, yesterday]) {
    await page.evaluate((ms) => setTestClock(ms), dayStart(date));
    await Promise.all([
      page.waitForEvent('load', { timeout: 15000 }),
      page.evaluate(() => window.dispatchEvent(new Event('online'))),
    ]);
    await page.waitForSelector('#levelSel:not(.bootShellSelect)');
    assert.ok((await cachePayloads(page)).some((p) => p.dailyId === date));
  }
  await context.close();
}));
