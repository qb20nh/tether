import { fileURLToPath } from 'node:url';
import { resolveBuildIdentity } from './resolve_build_identity.js';

export const matchesPagesBuildIdentity = (published, expected) =>
  Number.isInteger(published?.buildNumber)
  && published.buildNumber === expected.buildNumber
  && typeof published.buildLabel === 'string'
  && published.buildLabel === expected.buildLabel;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    // Consume JSON from stdin only; callers cannot select a filesystem path.
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 4096) throw new Error('Published build identity exceeds size limit');
    }
    const published = JSON.parse(input);
    process.exitCode = matchesPagesBuildIdentity(published, resolveBuildIdentity()) ? 0 : 1;
  } catch {
    process.exitCode = 1;
  }
}
