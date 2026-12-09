import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const positiveId = (value) => typeof value === 'string' && /^[1-9]\d*$/.test(value);

export async function waitPagesArtifact({ repository, runId, artifactId, name, token }, {
  fetchImpl = fetch, delay = sleep, attempts = 10,
} = {}) {
  const parts = repository?.split('/') ?? [];
  if (parts.length !== 2 || parts.some((part) => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')
    || !positiveId(runId) || !positiveId(artifactId) || !token
    || !name?.startsWith(`github-pages-${runId}-`) || !positiveId(name.slice(`github-pages-${runId}-`.length))) {
    throw new Error('Invalid Pages artifact handoff');
  }
  // Read only the exact workflow run, never a repository-wide artifact name.
  const url = new URL(`https://api.github.com/repos/${parts.map(encodeURIComponent).join('/')}/actions/runs/${runId}/artifacts`);
  url.searchParams.set('name', name);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(15000),
      });
    } catch {
      // Network failures are retryable while waiting for metadata. No writes.
    }
    if (response?.ok) {
      const result = await response.json();
      if (!Array.isArray(result?.artifacts) || !Number.isSafeInteger(result.total_count)
        || result.total_count < 0 || result.total_count !== result.artifacts.length) {
        throw new Error('Invalid Pages artifact metadata');
      }
      if (result.total_count > 1) throw new Error('Ambiguous Pages artifact handoff');
      if (result.total_count === 1) {
        const artifact = result.artifacts[0];
        if (artifact.name !== name || !Number.isSafeInteger(artifact.id) || String(artifact.id) !== artifactId
          || artifact.expired !== false) {
          throw new Error('Pages artifact identity mismatch or expired artifact');
        }
        return artifactId;
      }
    } else if (response && ![404, 429].includes(response.status) && response.status < 500) {
      throw new Error(`Pages artifact lookup failed (HTTP ${response.status})`);
    }
    if (attempt + 1 < attempts) await delay(Math.min(1000 * 2 ** attempt, 15000));
  }
  throw new Error('Pages artifact did not become visible; retry only the deploy job');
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
