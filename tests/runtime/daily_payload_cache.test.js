import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyPayloadCache } from '../../src/app/daily_payload_cache.js';

const fakeIndexedDB = () => {
  const values = new Map();
  let fail = false;
  const db = {
    transaction() {
      if (fail) throw new Error('synthetic transaction failure');
      const tx = {
        objectStore: () => ({
          get(key) {
            const request = { result: values.get(key) };
            queueMicrotask(() => {
              request.onsuccess?.();
              queueMicrotask(() => tx.oncomplete?.());
            });
            return request;
          },
          add(value, key) { values.set(key, value); },
          getAllKeys() {
            const request = { result: [...values.keys()] };
            queueMicrotask(() => request.onsuccess?.());
            return request;
          },
          delete(key) { values.delete(key); },
        }),
      };
      return tx;
    },
  };
  return {
    indexedDB: { open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    } },
    fail: () => { fail = true; },
    values,
  };
};

const key = 'https://example.test/daily/|2026-03-07';
const first = { canonicalKey: 'A' };
const replacement = { canonicalKey: 'B' };

test('failed shared cache transaction never replaces a previously committed value', async () => {
  const fake = fakeIndexedDB();
  const cache = createDailyPayloadCache(fake.indexedDB);
  assert.deepEqual(await cache.accept(key, first), first);
  fake.fail();
  assert.deepEqual(await cache.accept(key, replacement), first);
  assert.deepEqual(await cache.get(key), first);
  assert.deepEqual(fake.values.get(key), first);
});

test('failed shared cache transaction with unknown previous value fails closed', async () => {
  const fake = fakeIndexedDB();
  const cache = createDailyPayloadCache(fake.indexedDB);
  fake.fail();
  assert.equal(await cache.accept(key, replacement), null);
  assert.equal(await cache.get(key), null);
  assert.equal(fake.values.size, 0);
});

test('memory-only environments preserve first accepted value', async () => {
  const cache = createDailyPayloadCache(null);
  assert.deepEqual(await cache.accept(key, first), first);
  assert.deepEqual(await cache.accept(key, replacement), first);
});
