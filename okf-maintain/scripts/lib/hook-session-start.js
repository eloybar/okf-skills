#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const { TARGET_STEERING_VERSION } = require('./steering.js');
const { installGitHook } = require('./hooks-installer.js');
const {
  STEERING_FILES,
  canonicalDir,
  findGitTopLevel,
  isOkfSteeringText,
  bootstrapWorkspace
} = require('./bootstrap.js');
const { findClosestOkfBundle } = require('./hook-stop-gate.js');

function findRootOkfBundle(gitRoot) {
  if (!gitRoot) return null;
  const docsOkf = path.join(gitRoot, 'docs', 'okf');
  if (fs.existsSync(docsOkf)) return docsOkf;
  const rootOkf = path.join(gitRoot, 'okf');
  if (fs.existsSync(rootOkf)) return rootOkf;
  return null;
}

function hasRootOkfSteeringFile(dir) {
  if (!dir) return false;
  for (const sName of STEERING_FILES) {
    const sPath = path.join(dir, sName);
    if (!fs.existsSync(sPath)) continue;
    try {
      if (isOkfSteeringText(fs.readFileSync(sPath, 'utf8'))) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

function collectDriftItemsFromBootstrap(res, bundleDir, options = {}) {
  const { includeBundleChecks = true, includeSteering = true, includeHooks = true } = options;
  const items = [];
  if (includeBundleChecks) {
    if (res.bundle.index.status === 'would_create' || res.bundle.log.status === 'would_create') {
      items.push('bundle missing index.md/log.md');
    }
    if (isLegacyV01Bundle(bundleDir)) {
      items.push('legacy v0.1 bundle (run okf-maintain --upgrade)');
    }
  }
  if (includeSteering) {
    for (const s of res.steering) {
      if (s.status === 'would_create') {
        items.push(`${s.file} missing`);
      } else if (s.status === 'would_append') {
        items.push(`${s.file} missing OKF directives`);
      } else if (s.status === 'would_update') {
        items.push(`${s.file} outdated (target v${TARGET_STEERING_VERSION})`);
      } else if (s.status === 'skipped_custom') {
        items.push(`${s.file} outdated (custom headings require manual merge)`);
      }
    }
  }
  if (includeHooks) {
    for (const h of res.hooks) {
      if (h.status === 'would_install') {
        items.push(`${h.target} hook not installed`);
      } else if (h.status === 'would_update') {
        items.push(`${h.target} hook outdated`);
      }
    }
  }
  return items;
}

function collectTargetWorkspaces(payload = {}) {
  const safePayload = (payload && typeof payload === 'object') ? payload : {};
  const candidates = [];
  if (Array.isArray(safePayload.workspacePaths)) {
    for (const p of safePayload.workspacePaths) {
      if (p && typeof p === 'string') candidates.push(p);
    }
  }
  if (safePayload.cwd && typeof safePayload.cwd === 'string') {
    candidates.push(safePayload.cwd);
  }
  if (candidates.length === 0) {
    candidates.push(process.cwd());
  }

  const seen = new Set();
  const results = [];
  for (const dir of candidates) {
    const found = findClosestOkfBundle(dir);
    if (!found) continue;
    const key = canonicalDir(found.workspaceRoot);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(found);
  }
  return results;
}

function isLegacyV01Bundle(bundleDir) {
  try {
    const indexPath = path.join(bundleDir, 'index.md');
    if (!fs.existsSync(indexPath)) return false;
    const raw = fs.readFileSync(indexPath, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!fmMatch) return true;
    return !/^okf_version\s*:/m.test(fmMatch[1]);
  } catch (e) {
    return false;
  }
}

function evaluateSessionStart({
  runtime = 'claude',
  payload = {},
  env = process.env,
  homeDir,
  claudeConfigDir,
  skillsRoot,
  scriptDir = __dirname
} = {}) {
  const workspaces = collectTargetWorkspaces(payload);
  if (workspaces.length === 0) {
    return { hasDrift: false, message: null, workspaces: [] };
  }

  const transcriptPath = (payload && typeof payload === 'object')
    ? (payload.transcript_path || payload.transcriptPath || null)
    : null;
  const driftedByRoot = new Map();
  const checkedParentRoots = new Set();
  let redirectedToParent = false;

  function addDrifted(targetRoot, targetBundleDir, items) {
    if (!items || items.length === 0) return;
    const key = canonicalDir(targetRoot);
    if (!driftedByRoot.has(key)) {
      driftedByRoot.set(key, { workspaceRoot: targetRoot, bundleDir: targetBundleDir, items: [] });
    }
    const entry = driftedByRoot.get(key);
    for (const it of items) {
      if (!entry.items.includes(it)) entry.items.push(it);
    }
  }

  function runCheck(targetRoot, targetBundleDir) {
    return bootstrapWorkspace({
      workspaceRoot: targetRoot,
      bundleArg: targetBundleDir,
      hooksArg: 'auto',
      scope: 'project',
      checkOnly: true,
      runtime,
      homeDir,
      claudeConfigDir,
      transcriptPath,
      scriptDir,
      env,
      skillsRoot
    });
  }

  for (const { bundleDir, workspaceRoot } of workspaces) {
    const gitRoot = findGitTopLevel(workspaceRoot);
    const isNestedInGitRepo = Boolean(gitRoot && canonicalDir(gitRoot) !== canonicalDir(workspaceRoot));

    if (isNestedInGitRepo) {
      if (isLegacyV01Bundle(bundleDir)) {
        addDrifted(workspaceRoot, bundleDir, ['legacy v0.1 bundle (run okf-maintain --upgrade)']);
      }
      const rootBundleDir = findRootOkfBundle(gitRoot);
      const gitKey = canonicalDir(gitRoot);
      if (rootBundleDir) {
        if (!checkedParentRoots.has(gitKey)) {
          checkedParentRoots.add(gitKey);
          const rootRes = runCheck(gitRoot, rootBundleDir);
          const rootItems = collectDriftItemsFromBootstrap(rootRes, rootBundleDir);
          if (rootItems.length > 0) {
            redirectedToParent = true;
            addDrifted(gitRoot, rootBundleDir, rootItems);
          }
        }
        continue;
      }

      // Nested bundle with no root OKF bundle (e.g., monorepo sub-package):
      // check git hook at gitRoot and steering at gitRoot if already present there.
      if (!checkedParentRoots.has(gitKey)) {
        checkedParentRoots.add(gitKey);
        const gitHookCheck = installGitHook({ workspaceRoot: gitRoot, checkOnly: true });
        if (gitHookCheck.status === 'would_install' || gitHookCheck.status === 'would_update') {
          redirectedToParent = true;
          addDrifted(gitRoot, bundleDir, [
            gitHookCheck.status === 'would_install' ? 'git hook not installed' : 'git hook outdated'
          ]);
        }
      }
      if (hasRootOkfSteeringFile(gitRoot)) {
        const rootRes = runCheck(gitRoot, bundleDir);
        const rootItems = collectDriftItemsFromBootstrap(rootRes, bundleDir, {
          includeBundleChecks: false,
          includeSteering: true,
          includeHooks: true
        });
        if (rootItems.length > 0) {
          redirectedToParent = true;
          addDrifted(gitRoot, bundleDir, rootItems);
        }
      } else {
        const subRes = runCheck(workspaceRoot, bundleDir);
        const subItems = collectDriftItemsFromBootstrap(subRes, bundleDir, {
          includeBundleChecks: false,
          includeSteering: true,
          includeHooks: true
        });
        addDrifted(workspaceRoot, bundleDir, subItems);
      }
      continue;
    }

    const res = runCheck(workspaceRoot, bundleDir);
    const items = collectDriftItemsFromBootstrap(res, bundleDir);
    addDrifted(workspaceRoot, bundleDir, items);
  }

  const drifted = Array.from(driftedByRoot.values());
  if (drifted.length === 0) {
    return { hasDrift: false, message: null, workspaces: [] };
  }

  const message = drifted.length === 1 && !redirectedToParent
    ? `[OKF Setup Drift] ${drifted[0].items.join('; ')}. Offer to run "okf-maintain --bootstrap" (or /okf) to bring steering and hooks up to date.`
    : `[OKF Setup Drift] ${drifted.map(w => `${path.basename(w.workspaceRoot)}: ${w.items.join(', ')}`).join(' | ')}. Offer to run "okf-maintain --bootstrap" (or /okf) in affected workspace(s).`;

  return { hasDrift: true, message, workspaces: drifted };
}

function runSessionStartCli(runtime = 'claude', rawInput = null) {
  let raw = rawInput;
  if (raw === null || raw === undefined) {
    try {
      raw = fs.readFileSync(0, 'utf8');
    } catch (e) {
      raw = '';
    }
  }

  let payload = {};
  try {
    if (raw && raw.trim()) {
      payload = JSON.parse(raw);
    }
  } catch (e) {
    payload = {};
  }

  const res = evaluateSessionStart({ runtime, payload });
  if (runtime === 'antigravity') {
    if (res.hasDrift) {
      process.stdout.write(JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: res.message } }]
      }));
    } else {
      process.stdout.write('{}');
    }
    process.exit(0);
  }

  if (res.hasDrift) {
    process.stdout.write(res.message + '\n');
  }
  process.exit(0);
}

function printHelp() {
  console.log(`
OKF SessionStart Hook Helper
Usage: node okf-maintain/scripts/lib/hook-session-start.js [--runtime claude|antigravity]

Reads hook JSON payload from stdin, runs a read-only bootstrap check on the
closest OKF bundle(s), and emits a concise setup-drift notice when steering,
hooks, or bundle metadata are out of date (silent when clean or no bundle exists).

Options:
  --runtime <claude|antigravity>  Output protocol to use (default: claude)
  -h, --help                      Show this help message and exit
`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const rtIdx = args.indexOf('--runtime');
  const runtime = (rtIdx !== -1 && args[rtIdx + 1]) ? args[rtIdx + 1] : 'claude';
  runSessionStartCli(runtime);
}

module.exports = {
  collectTargetWorkspaces,
  isLegacyV01Bundle,
  evaluateSessionStart,
  runSessionStartCli
};
