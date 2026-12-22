'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SUITE_VERSION = require(path.join(REPO_ROOT, 'package.json')).version;
const STEERING_VERSION = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'steering.js')).TARGET_STEERING_VERSION;

const SCRIPTS = {
  taxonomy: path.join(REPO_ROOT, 'okf-wayfinder', 'scripts', 'wayfinder_taxonomy.js'),
  lint: path.join(REPO_ROOT, 'okf-lint', 'scripts', 'lint.js'),
  maintain: path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'maintain.js'),
  query: path.join(REPO_ROOT, 'okf-query', 'scripts', 'query.js'),
  visualize: path.join(REPO_ROOT, 'okf-visualize', 'scripts', 'visualize.js'),
  upgrade: path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'upgrade.js'),
  prune: path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'prune.js'),
  learn: path.join(REPO_ROOT, 'okf-learn', 'scripts', 'learn.js'),
  checkJs: path.join(REPO_ROOT, 'scripts', 'check-js.js'),
  syncSkills: path.join(REPO_ROOT, 'scripts', 'sync-skills.js')
};

function createTempDir(prefix = 'okf-lifecycle-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir, branch = null) {
  const initCmd = branch ? `git init -b ${branch}` : 'git init';
  execSync(initCmd, { cwd: dir, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: dir, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: dir, stdio: 'ignore' });
}

function cleanupDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {}
}

module.exports = {
  REPO_ROOT,
  SCRIPTS,
  SUITE_VERSION,
  STEERING_VERSION,
  createTempDir,
  initGitRepo,
  cleanupDir
};
