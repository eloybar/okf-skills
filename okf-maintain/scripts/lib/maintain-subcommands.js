'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  parseFrontmatter,
  resolveWorkspaceAndBundle: resolveWorkspaceAndBundleCore,
  resolveTelemetryPath,
  resolveResourceLocalPath
} = require('./okf-core.js');
const { rotateLogFile } = require('./log-rotation.js');
const { installHooks, parseHookTargets } = require('./hooks-installer.js');
const { bootstrapWorkspace } = require('./bootstrap.js');
const { createFrontier } = require('./frontier.js');
const { createVerifier } = require('./verify.js');
const { createTelemetryNudge } = require('./telemetry-nudge.js');

function defaultResolveWorkspaceAndBundle(args) {
  return resolveWorkspaceAndBundleCore(args, {
    valueFlags: [
      '--bundle', '--actor', '--by', '--stale-after', '--telemetry',
      '--brain-dir', '--user', '--agent', '--home', '--source', '--ack-reason',
      '--keep-dates', '--max-kb'
    ],
    positionalDisabledFlags: ['--verify', '--stale-after', '--clear-stale', '--evaluate']
  });
}

function getDefaultVerifyConcepts() {
  const { walkConceptFiles, appendLogEntry } = createFrontier({
    parseFrontmatter,
    resolveResourceLocalPath
  });
  return createVerifier({ parseFrontmatter, walkConceptFiles, appendLogEntry }).verifyConcepts;
}

function getDefaultEvaluateSkillsPerformance() {
  return createTelemetryNudge({ resolveTelemetryPath }).evaluateSkillsPerformance;
}

/**
 * Handle `--rotate-log` subcommand: archive old log.md date sections.
 * Returns CLI exit code (0 on success).
 */
function runRotateLogCommand({
  args,
  isCheckMode = false,
  isJson = false,
  resolveWorkspaceAndBundle = defaultResolveWorkspaceAndBundle
}) {
  const { bundleRoot } = resolveWorkspaceAndBundle(args);
  const keepIdx = args.indexOf('--keep-dates');
  const keepDates = (keepIdx !== -1 && args[keepIdx + 1]) ? parseInt(args[keepIdx + 1], 10) : 10;
  const maxKbIdx = args.indexOf('--max-kb');
  const maxBytes = (maxKbIdx !== -1 && args[maxKbIdx + 1]) ? parseInt(args[maxKbIdx + 1], 10) * 1024 : 32768;
  const rotCheck = isCheckMode || args.includes('--dry-run');
  const rotForce = args.includes('--force');
  const res = rotateLogFile(bundleRoot, {
    keepDates: Number.isFinite(keepDates) && keepDates >= 1 ? keepDates : 10,
    maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 32768,
    force: rotForce,
    checkOnly: rotCheck
  });
  if (isJson) {
    console.log(JSON.stringify({ success: true, bundleRoot, ...res }, null, 2));
  } else if (!res.rotated) {
    console.log(`OKF log.md rotation skipped (${res.reason}; ${Math.round(res.beforeBytes / 1024 * 10) / 10} KB, ${res.keptDates} date(s)).`);
  } else {
    const verb = rotCheck ? 'Would rotate' : 'Rotated';
    console.log(`${verb} log.md: archived ${res.archivedDates} date(s) into ${res.archiveFiles.join(', ')}; kept ${res.keptDates} date(s) (${(res.beforeBytes / 1024).toFixed(1)} KB -> ${(res.afterBytes / 1024).toFixed(1)} KB).`);
  }
  return 0;
}

/**
 * Handle `--bootstrap` subcommand: scaffold bundle, sync steering, install hooks, and lint.
 * Returns CLI exit code (0 on success, 1 on failure).
 */
function runBootstrapCommand({
  args,
  isCheckMode = false,
  isJson = false,
  scriptsDir = path.resolve(__dirname, '..')
}) {
  const getFlagVal = (flag) => {
    const idx = args.indexOf(flag);
    return (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) ? args[idx + 1] : null;
  };
  const workspaceRoot = process.cwd();
  const bundleArg = getFlagVal('--bundle');
  const steeringArg = getFlagVal('--steering');
  const hooksArg = getFlagVal('--hooks') || 'auto';
  const scope = getFlagVal('--scope') || 'project';
  const bootCheck = isCheckMode || args.includes('--dry-run');
  const bootForce = args.includes('--force');

  try {
    const res = bootstrapWorkspace({
      workspaceRoot,
      bundleArg,
      steeringArg,
      hooksArg,
      scope,
      checkOnly: bootCheck,
      force: bootForce
    });

    let lint = null;
    if (!bootCheck && fs.existsSync(res.bundle.root)) {
      const siblingLinter = path.resolve(scriptsDir, '../../okf-lint/scripts/lint.js');
      const wsLinter = path.join(workspaceRoot, 'okf-lint', 'scripts', 'lint.js');
      const linterScript = fs.existsSync(siblingLinter) ? siblingLinter : (fs.existsSync(wsLinter) ? wsLinter : null);
      if (linterScript) {
        let raw = '';
        let exitCode = 0;
        try {
          raw = execFileSync(
            process.execPath,
            [linterScript, '--bundle', res.bundle.root, '--drift', '--json'],
            { cwd: workspaceRoot, encoding: 'utf8', env: { ...process.env, OKF_INTERNAL_CALL: '1' } }
          );
        } catch (err) {
          exitCode = typeof err.status === 'number' ? err.status : 1;
          raw = (err.stdout || '').toString();
        }
        try {
          const parsed = JSON.parse(raw);
          const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
          const warnings = Array.isArray(parsed.warnings) ? parsed.warnings : [];
          lint = { passed: exitCode === 0 && errors.length === 0, errors, warnings };
        } catch (e) {
          lint = { passed: exitCode === 0, errors: [], warnings: [] };
        }
      }
    }

    const output = { ...res, lint };
    if (isJson) {
      console.log(JSON.stringify(output, null, 2));
    } else {
      console.log(`OKF Bootstrap (${bootCheck ? 'Dry Run' : 'Applied'}, runtime: ${res.runtime || 'cli'}, scope: ${res.scope})`);
      console.log('----------------------------------------');
      console.log(`Bundle (${res.bundle.relativePath}/):`);
      console.log(`  - index.md: ${res.bundle.index.status}`);
      console.log(`  - log.md:   ${res.bundle.log.status}`);
      console.log('Steering:');
      for (const s of res.steering) {
        console.log(`  - ${s.file}: ${s.status}`);
        if (s.unexpectedHeadings && s.unexpectedHeadings.length > 0) {
          console.log(`    ⚠️  unexpected heading(s): ${s.unexpectedHeadings.join(', ')}`);
        }
      }
      console.log('Hooks:');
      if (res.hooks.length === 0) {
        console.log('  - (none)');
      } else {
        for (const h of res.hooks) {
          console.log(`  - [${h.target}] ${h.status}${h.path ? `: ${h.path}` : ''}`);
          if (h.warning) console.log(`    ⚠️  ${h.warning}`);
          if (h.reason) console.log(`    ℹ️  ${h.reason}`);
        }
      }
      if (lint) {
        console.log(`Lint verification: ${lint.passed ? 'Passed' : 'Failed'} (${lint.errors.length} error(s), ${lint.warnings.length} warning(s))`);
      }
      console.log('----------------------------------------');
    }
    return res.success && (!lint || lint.passed) ? 0 : 1;
  } catch (err) {
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: err.message }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    return 1;
  }
}

/**
 * Handle `--install-hooks` subcommand: install git/claude/antigravity OKF hooks.
 * Returns CLI exit code (0 on success, 1 on failure).
 */
function runInstallHooksCommand({
  args,
  isCheckMode = false,
  isJson = false,
  resolveWorkspaceAndBundle = defaultResolveWorkspaceAndBundle
}) {
  const { workspaceRoot } = resolveWorkspaceAndBundle(args);
  const ihIdx = args.indexOf('--install-hooks');
  const targetIdx = args.indexOf('--target');
  let rawTargets = null;
  if (args[ihIdx + 1] && !args[ihIdx + 1].startsWith('--')) {
    rawTargets = args[ihIdx + 1];
  } else if (targetIdx !== -1 && args[targetIdx + 1] && !args[targetIdx + 1].startsWith('--')) {
    rawTargets = args[targetIdx + 1];
  }
  const scopeIdx = args.indexOf('--scope');
  const scope = (scopeIdx !== -1 && args[scopeIdx + 1] && !args[scopeIdx + 1].startsWith('--'))
    ? args[scopeIdx + 1]
    : 'project';
  const hooksCheck = isCheckMode || args.includes('--dry-run');
  const hooksForce = args.includes('--force');

  try {
    const targets = parseHookTargets(rawTargets);
    const res = installHooks({
      workspaceRoot,
      targets,
      scope,
      checkOnly: hooksCheck,
      force: hooksForce
    });
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`OKF Hook Installation (${hooksCheck ? 'Dry Run' : 'Applied'}, scope: ${scope})`);
      console.log('----------------------------------------');
      for (const r of res.results) {
        console.log(`  - [${r.target}] ${r.status}: ${r.path}`);
        if (r.warning) console.log(`    ⚠️  ${r.warning}`);
        if (r.reason) console.log(`    ℹ️  ${r.reason}`);
      }
      console.log('----------------------------------------');
    }
    return res.success ? 0 : 1;
  } catch (err) {
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: err.message }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    return 1;
  }
}

/**
 * Handle `--verify`, `--stale-after`, and `--clear-stale` subcommands.
 * Returns CLI exit code (0 on success, 1 on failure).
 */
function runVerifyCommand({
  args,
  isJson = false,
  resolveWorkspaceAndBundle = defaultResolveWorkspaceAndBundle,
  verifyConcepts = null,
  scriptsDir = path.resolve(__dirname, '..')
}) {
  const verifyFn = verifyConcepts || getDefaultVerifyConcepts();
  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
  const hasVerifyFlag = args.includes('--verify');
  const allStale = args.includes('--all-stale');
  const allConcepts = args.includes('--all');
  const byIdx = args.indexOf('--by') !== -1 ? args.indexOf('--by') : args.indexOf('--actor');
  const byActor = (byIdx !== -1 && args[byIdx + 1] && !args[byIdx + 1].startsWith('--'))
    ? args[byIdx + 1]
    : null;

  let staleAfterSpec = undefined;
  if (args.includes('--clear-stale')) {
    staleAfterSpec = 'none';
  } else {
    const staleIdx = args.indexOf('--stale-after');
    if (staleIdx !== -1 && args[staleIdx + 1] && !args[staleIdx + 1].startsWith('--')) {
      staleAfterSpec = args[staleIdx + 1];
    }
  }

  const valueFlags = new Set(['--bundle', '--by', '--actor', '--stale-after', '--telemetry']);
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (valueFlags.has(tok)) {
      i++;
      continue;
    }
    if (tok === '--verify' || tok === '--concept') {
      if (args[i + 1] && !args[i + 1].startsWith('--')) {
        targets.push(args[i + 1]);
        i++;
      }
      continue;
    }
    if (!tok.startsWith('--')) {
      targets.push(tok);
    }
  }

  if (targets.length === 0 && !allStale && !allConcepts) {
    const msg = 'Error: Specify at least one concept path (e.g. --verify concepts/auth.md), --all-stale, or --all.';
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: msg }));
    } else {
      console.error(msg);
    }
    return 1;
  }

  try {
    const verifyResult = verifyFn({
      bundleRoot,
      workspaceRoot,
      targets,
      allStale,
      allConcepts,
      verify: hasVerifyFlag,
      byActor,
      staleAfterSpec
    });

    let lintPassed = true;
    const siblingLintScript = path.resolve(scriptsDir, '..', '..', 'okf-lint', 'scripts', 'lint.js');
    const workspaceLintScript = path.join(workspaceRoot, 'okf-lint', 'scripts', 'lint.js');
    const lintScript = fs.existsSync(siblingLintScript) ? siblingLintScript : workspaceLintScript;
    if (fs.existsSync(lintScript)) {
      try {
        execFileSync(process.execPath, [lintScript, '--bundle', bundleRoot, '--drift'], {
          cwd: workspaceRoot,
          stdio: 'ignore',
          env: { ...process.env, OKF_INTERNAL_CALL: '1' }
        });
        lintPassed = true;
      } catch (e) {
        lintPassed = false;
      }
    }
    verifyResult.lintPassed = lintPassed;

    if (isJson) {
      console.log(JSON.stringify(verifyResult, null, 2));
    } else {
      console.log(`OKF Concept Verification Complete ✓`);
      console.log(`----------------------------------------`);
      if (hasVerifyFlag) {
        console.log(`Verifier Actor:        ${verifyResult.verifierActor}`);
        console.log(`Verified At:           ${verifyResult.verifiedAt}`);
      }
      console.log(`Concepts Updated:      ${verifyResult.verifiedCount}`);
      for (const r of verifyResult.results) {
        const tierPart = r.trustTier ? ` [Trust Tier: ${r.trustTier}]` : '';
        const stalePart = r.staleAfter ? ` (stale_after: ${r.staleAfter})` : '';
        console.log(`  - ${r.file}${tierPart}${stalePart}`);
      }
      console.log(`Log recorded:          ${verifyResult.logUpdated ? 'Yes' : 'No'}`);
      console.log(`Lint verification:     ${lintPassed ? 'Passed' : 'Failed'}`);
      console.log(`----------------------------------------`);
    }
    return 0;
  } catch (err) {
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: err.message }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    return 1;
  }
}

/**
 * Handle `--evaluate` subcommand: audit session transcript and passive telemetry.
 * Returns CLI exit code (0 on success).
 */
function runEvaluateCommand({
  args,
  isJson = false,
  evaluateSkillsPerformance = null
}) {
  const evaluateFn = evaluateSkillsPerformance || getDefaultEvaluateSkillsPerformance();
  const telPath = resolveTelemetryPath(args) || path.join(os.homedir(), '.okf', 'telemetry.jsonl');
  if (args.includes('--reset')) {
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(telPath, '', 'utf8');
    } catch (e) {}
    if (isJson) {
      console.log(JSON.stringify({ success: true, reset: true, telemetryPath: telPath }, null, 2));
    } else {
      console.log('✓ OKF telemetry log cleared.');
    }
    return 0;
  }

  const evalIdx = args.indexOf('--evaluate');
  let conversationId = null;
  if (args[evalIdx + 1] && !args[evalIdx + 1].startsWith('--')) {
    conversationId = args[evalIdx + 1];
  }
  const brainIdx = args.indexOf('--brain-dir');
  const brainDir = (brainIdx !== -1 && args[brainIdx + 1]) ? path.resolve(args[brainIdx + 1]) : undefined;
  const report = evaluateFn({ conversationId, brainDir, telemetryPath: telPath });
  if (isJson) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  const c = report.conversation;
  const t = report.telemetry;
  console.log('==========================================================');
  console.log(`OKF Skill Self-Improvement Report${c.conversationId ? ` (Conversation: ${c.conversationId})` : ''}`);
  console.log('==========================================================');
  if (c.warning) {
    console.log(`⚠️  Warning:          ${c.warning}`);
  }
  if (c.found && c.transcriptFormat !== 'unrecognized' && c.transcriptFormat !== 'empty') {
    console.log(`Session Metrics:     ${c.stepCount} steps | ${c.userTurnCount} user turns | ${c.durationMinutes} min${c.transcriptFormat ? ` | Format: ${c.transcriptFormat}` : ''}`);
    console.log(`Gate Compliance:     ${c.gateCompliance.scorePercent}%`);
    console.log(`  - Session-start lint --drift:   ${c.gateCompliance.sessionStartLint ? 'PASS' : 'MISS'}`);
    console.log(`  - Pre-work okf-query calls:     ${c.gateCompliance.preWorkQueries > 0 ? `PASS (${c.gateCompliance.preWorkQueries} calls)` : 'MISS'}`);
    console.log(`  - OKF Check citations:          ${c.gateCompliance.conceptCitations > 0 ? `PASS (${c.gateCompliance.conceptCitations} turns)` : 'MISS'}`);
    console.log(`  - Pre-completion okf-maintain:  ${c.gateCompliance.preCompletionMaintain ? 'PASS' : (c.gateCompliance.manualMaintainInvoked ? 'MISS (manual user /okf-maintain rescue)' : 'MISS')}`);
    console.log('----------------------------------------------------------');
    console.log('Transcript Friction:');
    console.log(`  - Query misses:                 ${c.friction.queryMisses.length}${c.friction.queryMisses.length ? ` (${c.friction.queryMisses.map(m => m.missedTarget).join(', ')})` : ''}`);
    console.log(`  - Context bloat (>40KB):        ${c.friction.contextBloat.length}${c.friction.contextBloat.length ? ` (${c.friction.contextBloat.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
    console.log(`  - Backgrounded slow commands:   ${c.friction.slowCommands.length}`);
    console.log(`  - Tool errors:                  ${c.friction.toolErrors.total} (edit_file target-not-found: ${c.friction.toolErrors.editFileTargetNotFound})`);
  } else {
    console.log('Transcript:          No matching conversation transcript found.');
  }
  console.log('----------------------------------------------------------');
  console.log(`Passive Telemetry:   ${t.totalEvents} CLI events recorded`);
  console.log(`  - Query misses:                 ${t.queryMisses.length} | Fallbacks used: ${t.fallbacksUsed.length}`);
  console.log(`  - Context bloats (>40KB):       ${t.contextBloats.length} | Slow runs: ${t.slowRuns.length}`);
  console.log('----------------------------------------------------------');
  console.log('Actionable Recommendations:');
  for (let i = 0; i < report.recommendations.length; i++) {
    const r = report.recommendations[i];
    console.log(`  ${i + 1}. [${r.priority}] (${r.category}) ${r.message}`);
  }
  console.log('==========================================================');
  return 0;
}

module.exports = {
  runRotateLogCommand,
  runBootstrapCommand,
  runInstallHooksCommand,
  runVerifyCommand,
  runEvaluateCommand
};
