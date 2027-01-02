import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function isPagesSourceFresh(sourceSha, legacyDaily, { cwd = process.cwd(), compareRemote = false } = {}) {
  if (typeof sourceSha !== 'string' || !/^[0-9a-f]{40}$/.test(sourceSha)) {
    throw new Error('Missing or invalid build commit');
  }
  const currentRef = compareRemote ? 'refs/remotes/origin/main' : 'HEAD';
  const git = (args, allowNoMatch = false) => {
    const result = spawnSync('/usr/bin/git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (result.error || (result.status !== 0 && !(allowNoMatch && result.status === 1))) {
      throw new Error('Unable to verify Pages source freshness');
    }
    return { matched: result.status === 0, output: result.stdout.trim() };
  };
  if (!git(['merge-base', '--is-ancestor', sourceSha, currentRef], true).matched) {
    throw new Error('Build commit is not an ancestor of main');
  }
  // The legacy pointer must not go backwards; other daily-only differences
  // do not change the application build used by current clients.
  const appCommit = (ref) => git(['log', '-1', '--format=%H', ref, '--', '.', ':(exclude)public/daily/**']).output;
  return appCommit(sourceSha) === appCommit(currentRef)
    && (!legacyDaily || git(['diff', '--quiet', '--no-ext-diff', '--no-textconv', sourceSha, currentRef, '--', 'public/daily/today.json'], true).matched);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const fresh = isPagesSourceFresh(process.env.SOURCE_SHA, process.env.LEGACY_DAILY_DEPLOY !== 'false', { compareRemote: true });
    console.log(`skip=${!fresh}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
