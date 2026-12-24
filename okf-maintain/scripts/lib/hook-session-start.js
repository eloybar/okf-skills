#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { TARGET_STEERING_VERSION } = require('./steering.js');
const { bootstrapWorkspace } = require('./bootstrap.js');
const { findClosestOkfBundle } = require('./hook-stop-gate.js');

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
    const key = path.resolve(found.workspaceRoot).toLowerCase();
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
  skillsRoot
} = {}) {
  const workspaces = collectTargetWorkspaces(payload);
  if (workspaces.length === 0) {
    return { hasDrift: false, message: null, workspaces: [] };
  }

  const resolvedHomeDir = homeDir !== undefined ? homeDir : os.homedir();
  const drifted = [];

  for (const { bundleDir, workspaceRoot } of workspaces) {
    const res = bootstrapWorkspace({
      workspaceRoot,
      bundleArg: bundleDir,
      hooksArg: 'auto',
      scope: 'project',
      checkOnly: true,
      runtime,
      homeDir: resolvedHomeDir,
      claudeConfigDir,
      env,
      skillsRoot
    });

    const items = [];
    if (res.bundle.index.status === 'would_create' || res.bundle.log.status === 'would_create') {
      items.push('bundle missing index.md/log.md');
    }
    if (isLegacyV01Bundle(bundleDir)) {
      items.push('legacy v0.1 bundle (run okf-maintain --upgrade)');
    }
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
    for (const h of res.hooks) {
      if (h.status === 'would_install') {
        items.push(`${h.target} hook not installed`);
      } else if (h.status === 'would_update') {
        items.push(`${h.target} hook outdated`);
      }
    }

    if (items.length > 0) {
      drifted.push({ workspaceRoot, bundleDir, items });
    }
  }

  if (drifted.length === 0) {
    return { hasDrift: false, message: null, workspaces: [] };
  }

  const message = drifted.length === 1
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
