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
