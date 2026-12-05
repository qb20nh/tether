import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesPagesBuildIdentity } from '../../scripts/check_pages_build_identity.js';

test('freshness requires both application build number and label', () => {
  const expected = { buildNumber: 205, buildLabel: 'new1234' };
  assert.equal(matchesPagesBuildIdentity({ ...expected, buildDateTime: 'ignored' }, expected), true);
  assert.equal(matchesPagesBuildIdentity({ buildNumber: 204, buildLabel: 'new1234' }, expected), false);
  assert.equal(matchesPagesBuildIdentity({ buildNumber: 205, buildLabel: 'old1234' }, expected), false);
  assert.equal(matchesPagesBuildIdentity({ buildNumber: '205', buildLabel: 'new1234' }, expected), false);
  assert.equal(matchesPagesBuildIdentity(null, expected), false);
});

test('build identity CLI consumes bounded JSON from stdin only', async () => {
  const { spawnSync } = await import('node:child_process');
  const { resolveBuildIdentity } = await import('../../scripts/resolve_build_identity.js');
  const run = (input) => spawnSync(process.execPath, ['scripts/check_pages_build_identity.js'], {
    input, encoding: 'utf8', timeout: 5000,
  }).status;
  assert.equal(run(JSON.stringify(resolveBuildIdentity())), 0);
  assert.equal(run(JSON.stringify({ buildNumber: 0, buildLabel: 'mismatch' })), 1);
  assert.equal(run('not JSON'), 1);
  assert.equal(run(' '.repeat(4097)), 1);
});
