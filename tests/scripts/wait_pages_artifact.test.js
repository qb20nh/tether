import assert from 'node:assert/strict';
import test from 'node:test';
import { waitPagesArtifact } from '../../scripts/wait_pages_artifact.js';

const handoff = { repository: 'owner/repo', runId: '123', artifactId: '456', name: 'github-pages-123-1', token: 'mock-token' };
const artifact = { id: 456, name: handoff.name, expired: false };
const response = (artifacts) => ({ ok: true, json: async () => ({ total_count: artifacts.length, artifacts }) });
const check = (sequence, { input = handoff, attempts = 10 } = {}) => {
  const calls = [], delays = [];
  const promise = waitPagesArtifact(input, {
    attempts,
    fetchImpl: async (url, opts) => {
      calls.push({ url: String(url), opts });
      const next = sequence.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    delay: async (ms) => { delays.push(ms); },
  });
  return { calls, delays, promise };
};

test('artifact visibility may lag upload; wait for exact ID without writing', async () => {
  const result = check([response([]), new Error('network'), { ok: false, status: 503 }, response([artifact])]);
  assert.equal(await result.promise, '456');
  assert.deepEqual(result.delays, [1000, 2000, 4000]);
  assert.equal(result.calls.length, 4);
  for (const { url, opts } of result.calls) {
    assert.equal(url, 'https://api.github.com/repos/owner/repo/actions/runs/123/artifacts?name=github-pages-123-1');
    assert.equal(opts.method, undefined); // GET only
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.Authorization, 'Bearer mock-token');
  }
});

test('deploy-only rerun still consumes original attempt artifact', async () => {
  const result = check([response([artifact])]);
  assert.equal(await result.promise, '456');
  assert.equal(result.delays.length, 0);
});

test('wrong ID, duplicate, wrong name, or expired artifact fails closed', async () => {
  for (const artifacts of [[{ ...artifact, id: 999 }], [artifact, artifact], [{ ...artifact, name: 'github-pages-123-2' }], [{ ...artifact, expired: true }]]) {
    const result = check([response(artifacts)]);
    await assert.rejects(result.promise, /handoff|mismatch|expired/);
    assert.equal(result.calls.length, 1);
    assert.equal(result.delays.length, 0);
  }
});

test('persistent absence is bounded; unauthorized request is not retried', async () => {
  const absent = check([response([]), response([]), response([])], { attempts: 3 });
  await assert.rejects(absent.promise, /retry only the deploy job/);
  assert.deepEqual(absent.delays, [1000, 2000]);
  const denied = check([{ ok: false, status: 403 }]);
  await assert.rejects(denied.promise, /HTTP 403/);
  assert.equal(denied.calls.length, 1);
});

test('reject malformed metadata and invalid handoffs before using the token', async () => {
  const invalid = check([], { input: { ...handoff, repository: 'owner/../repo' } });
  await assert.rejects(invalid.promise, /Invalid Pages artifact handoff/);
  assert.equal(invalid.calls.length, 0);
  const malformed = check([{ ok: true, json: async () => ({ total_count: 2, artifacts: [artifact] }) }]);
  await assert.rejects(malformed.promise, /Invalid Pages artifact metadata/);
  assert.equal(malformed.calls.length, 1);
});

test('transient read errors use bounded backoff without parallel lookups', async () => {
  const result = check([
    { ok: false, status: 404 }, { ok: false, status: 429 },
    ...Array.from({ length: 5 }, () => response([])), response([artifact]),
  ]);
  assert.equal(await result.promise, '456');
  assert.deepEqual(result.delays, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(result.calls.length, 8);
});
