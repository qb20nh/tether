import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const repoFile = (...parts) => path.join(process.cwd(), ...parts);

const readJson = (...parts) => JSON.parse(fs.readFileSync(repoFile(...parts), 'utf8'));
const readText = (...parts) => fs.readFileSync(repoFile(...parts), 'utf8');

test('package metadata standardizes on pnpm and only-allow', () => {
  const pkg = readJson('package.json');
  const jscpdConfig = readJson('.jscpd.json');
  assert.equal(pkg.packageManager, 'pnpm@10.30.3');
  assert.equal(pkg.scripts.preinstall, 'npx --yes only-allow pnpm');
  assert.equal(pkg.scripts.build, 'vite build');
  assert.equal(pkg.scripts['verify:duplication'], 'jscpd --config .jscpd.json src scripts src-tauri/src vite.config.js');
  assert.equal(pkg.scripts['verify:release-no-debug'], 'node scripts/verify_release_no_debug_artifacts.js');
  assert.equal(jscpdConfig.threshold, 1);
  assert.equal(jscpdConfig.gitignore, true);
  assert.equal(jscpdConfig.maxLines, 10000);
  assert.equal(jscpdConfig.maxSize, '1mb');
  assert.deepEqual(jscpdConfig.ignore, ['**/generated/**']);
  assert.equal(fs.existsSync(repoFile('package-lock.json')), false);
});

test('tauri and CI workflows use pnpm with cached store settings', () => {
  const tauriConfig = readJson('src-tauri', 'tauri.conf.json');
  assert.equal(tauriConfig.build.beforeBuildCommand, 'pnpm run build');
  assert.equal(tauriConfig.build.beforeDevCommand, 'pnpm run dev');

  const deployWorkflow = readText('.github', 'workflows', 'deploy.yml');
  assert.match(deployWorkflow, /uses:\s+pnpm\/action-setup@v4/);
  assert.match(deployWorkflow, /node-version:\s+22/);
  assert.match(deployWorkflow, /cache:\s+pnpm/);
  assert.match(deployWorkflow, /cache-dependency-path:\s+pnpm-lock\.yaml/);
  assert.match(deployWorkflow, /pnpm install --frozen-lockfile/);
  assert.match(deployWorkflow, /pnpm run verify:duplication/);
  assert.doesNotMatch(deployWorkflow, /^\s*cache:\s+npm\s*$/m);
  assert.doesNotMatch(deployWorkflow, /^\s*run:\s+npm ci\s*$/m);
  assert.doesNotMatch(deployWorkflow, /^\s*run:\s+npm install\s*$/m);

  const releaseWorkflow = readText('.github', 'workflows', 'release.yml');
  assert.match(releaseWorkflow, /uses:\s+pnpm\/action-setup@v4/);
  assert.match(releaseWorkflow, /node-version:\s+22/);
  assert.match(releaseWorkflow, /cache:\s+pnpm/);
  assert.match(releaseWorkflow, /cache-dependency-path:\s+pnpm-lock\.yaml/);
  assert.match(releaseWorkflow, /pnpm install --frozen-lockfile/);
  assert.match(releaseWorkflow, /pnpm run verify:duplication/);
  assert.doesNotMatch(releaseWorkflow, /^\s*cache:\s+npm\s*$/m);
  assert.doesNotMatch(releaseWorkflow, /^\s*run:\s+npm ci\s*$/m);
  assert.doesNotMatch(releaseWorkflow, /^\s*run:\s+npm run build\s*$/m);
});

test('Pages build and deployment use an immutable cross-job artifact handoff', () => {
  const workflow = readText('.github', 'workflows', 'deploy.yml');
  const [build, deploy] = workflow.split(/^  deploy:\s*$/m);
  assert.ok(build && deploy);
  assert.match(build, /^concurrency:\n  group: pages\n  queue: max\n  cancel-in-progress: false$/m);
  assert.match(build, /artifact_name=github-pages-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}/);
  assert.match(build, /artifact_id: \$\{\{ steps\.upload\.outputs\.artifact_id \}\}/);
  assert.match(build, /name: \$\{\{ steps\.handoff\.outputs\.artifact_name \}\}/);
  assert.doesNotMatch(build, /actions\/deploy-pages|id-token: write|pages: write/);
  assert.match(build, /Verify upload receipt[\s\S]*PAGES_ARTIFACT_ID: \$\{\{ steps\.upload\.outputs\.artifact_id \}\}[\s\S]*exit 1/);
  assert.match(deploy, /needs: build/);
  assert.match(deploy, /if: needs\.build\.outputs\.artifact_id != ''/);
  assert.match(deploy, /PAGES_ARTIFACT_ID: \$\{\{ needs\.build\.outputs\.artifact_id \}\}/);
  assert.match(deploy, /PAGES_ARTIFACT_NAME: \$\{\{ needs\.build\.outputs\.artifact_name \}\}/);
  assert.match(deploy, /node scripts\/wait_pages_artifact\.js[\s\S]*fetch --no-tags origin refs\/heads\/main:refs\/remotes\/origin\/main[\s\S]*node scripts\/check_pages_source_freshness\.js[\s\S]*actions\/deploy-pages@v4/);
  assert.match(deploy, /artifact_name: \$\{\{ needs\.build\.outputs\.artifact_name \}\}/);
  assert.doesNotMatch(deploy, /actions\/upload-pages-artifact|pnpm run build/);
  assert.doesNotMatch(workflow, /^\s+ref:/m);
  assert.match(build, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(build, /github\.event\.workflow_run\.head_branch == 'main'/);
});
