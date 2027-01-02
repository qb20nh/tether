import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const positiveId = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const validRepoPart = (part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..';

function artifactUrl({ repository, runId, artifactId, name, token }) {
  const parts = typeof repository === 'string' ? repository.split('/') : [];
  const prefix = `github-pages-${runId}-`;
  if (parts.length !== 2 || !parts.every(validRepoPart) || !positiveId(runId) || !positiveId(artifactId)
    || !token || typeof name !== 'string' || !name.startsWith(prefix) || !positiveId(name.slice(prefix.length))) {
    throw new Error('Invalid Pages artifact handoff');
  }
  // Read only this workflow run's exact artifact name, never a repository-wide name.
  const url = new URL(`https://api.github.com/repos/${parts.map(encodeURIComponent).join('/')}/actions/runs/${runId}/artifacts`);
  url.searchParams.set('name', name);
  return url;
}

function matchesArtifact(result, name, artifactId) {
  if (!Array.isArray(result?.artifacts) || !Number.isSafeInteger(result.total_count)
    || result.total_count < 0 || result.total_count !== result.artifacts.length) {
    throw new Error('Invalid Pages artifact metadata');
  }
  if (result.total_count > 1) throw new Error('Ambiguous Pages artifact handoff');
  if (result.total_count === 0) return false;
  const artifact = result.artifacts[0];
  if (artifact?.name !== name || !Number.isSafeInteger(artifact.id) || String(artifact.id) !== artifactId
    || artifact.expired !== false) {
    throw new Error('Pages artifact identity mismatch or expired artifact');
  }
  return true;
}

async function lookupArtifact(url, { token, name, artifactId }, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
  } catch {
    // Network failures are retryable while waiting for metadata. No writes.
    return false;
  }
  if (response.ok) return matchesArtifact(await response.json(), name, artifactId);
  if ([404, 429].includes(response.status) || response.status >= 500) return false;
  throw new Error(`Pages artifact lookup failed (HTTP ${response.status})`);
}

export async function waitPagesArtifact(handoff, { fetchImpl = fetch, delay = sleep, attempts = 10 } = {}) {
  const url = artifactUrl(handoff);
  // Sequential retries are required: do not send the next lookup until the
  // previous one failed and its backoff has elapsed.
  async function poll(attempt) {
    if (attempt >= attempts) throw new Error('Pages artifact did not become visible; retry only the deploy job');
    if (await lookupArtifact(url, handoff, fetchImpl)) return handoff.artifactId;
    if (attempt + 1 < attempts) await delay(Math.min(1000 * 2 ** attempt, 15000));
    return poll(attempt + 1);
  }
  return poll(0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await waitPagesArtifact({
      repository: process.env.GITHUB_REPOSITORY, runId: process.env.GITHUB_RUN_ID,
      artifactId: process.env.PAGES_ARTIFACT_ID, name: process.env.PAGES_ARTIFACT_NAME,
      token: process.env.GH_TOKEN,
    });
    console.log('Verified the exact Pages artifact is visible.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
