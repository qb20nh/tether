import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveBuildIdentity } from './resolve_build_identity.js';

export const matchesPagesBuildIdentity = (published, expected) =>
  Number.isInteger(published?.buildNumber)
  && published.buildNumber === expected.buildNumber
  && typeof published.buildLabel === 'string'
  && published.buildLabel === expected.buildLabel;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const published = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    process.exitCode = matchesPagesBuildIdentity(published, resolveBuildIdentity()) ? 0 : 1;
  } catch {
    process.exitCode = 1;
  }
}
