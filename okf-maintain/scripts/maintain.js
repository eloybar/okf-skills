const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync } = require('child_process');

const {
  parseFrontmatter,
  detectRuntimeMetadata,
  resolveTelemetryPath,
  resolveTelemetryArchivePath,
  recordTelemetry,
  resolveResourceLocalPath,
  isReservedBundleFile
} = require('./lib/okf-core.js');

const { createTelemetryNudge } = require('./lib/telemetry-nudge.js');
const { createGitDrift } = require('./lib/git-drift.js');
const { createFrontier } = require('./lib/frontier.js');
const { createVerifier } = require('./lib/verify.js');
const { createDriftAnalyzer } = require('./lib/drift-analyzer.js');
const { isLogArchiveFile, rotateLogFile } = require('./lib/log-rotation.js');
const {
  TARGET_STEERING_VERSION,
  compareVersions,
  resolveSkillsBase,
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings
} = require('./lib/steering.js');







const {
  ROOT_HYGIENE_FILES,
  isRootHygieneQueryTarget,
  checkSessionAnomaliesForNudge,
  fileUriToPath,
  evaluateSkillsPerformance
} = createTelemetryNudge({ resolveTelemetryPath });

const {
  getGitTopLevel,
  resolveGitScope,
  getRepoCommitTimeMap,
  getRepoDirtySet,
  getGitCommitISO,
  getGitLastModifiedISO,
  isPathDirty,
  isCoModifiedInLatestCommit,
  getEffectiveConceptTime,
  getResourceEffectiveModifiedISO,
  hasConceptSemanticEdit
} = createGitDrift({ parseFrontmatter, isReservedBundleFile });

const {
  IGNORED_FRONTIER_EXTENSIONS,
  isBoilerplateFrontierFile,
  isHashedBuildAsset,
  healStaleHashedAssetBindings,
  IGNORED_FRONTIER_FILES,
  compileGitignorePattern,
  loadGitignorePatterns,
  isOkfBundleDir,
  isCoveredByResource,
  scanWorkspaceFiles,
  walkConceptFiles,
  collectBundleMarkdownLower,
  isAcknowledgedInBundle,
  updateIndexFrontier,
  appendLogEntry,
  extractIndexedConceptPaths,
  findUnindexedConcepts,
  updateIndexConcepts
} = createFrontier({ parseFrontmatter, resolveResourceLocalPath });

const {
  updateConceptTimestamp,
  resolveDefaultVerifierActor,
  parseStaleAfterSpec,
  updateConceptVerification,
  resolveConceptTargetFile,
  verifyConcepts
} = createVerifier({ parseFrontmatter, walkConceptFiles, appendLogEntry });

const {
  analyzeConceptDrift,
  resolveDriftGuardApprovals
} = createDriftAnalyzer({
  parseFrontmatter,
  resolveResourceLocalPath,
  isReservedBundleFile,
  getEffectiveConceptTime,
  isCoModifiedInLatestCommit,
  getResourceEffectiveModifiedISO,
  hasConceptSemanticEdit
});

function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  let rawBundleArg = (bundleIdx !== -1 && args[bundleIdx + 1]) ? args[bundleIdx + 1] : null;
  const hasPositionalModeFlag = args.some(a =>
    a === '--verify' || a === '--stale-after' || a === '--clear-stale' || a === '--evaluate'
  );
  if (!rawBundleArg && !hasPositionalModeFlag) {
    const valueFlags = new Set([
      '--bundle', '--actor', '--by', '--stale-after', '--telemetry',
      '--brain-dir', '--user', '--agent', '--home', '--source', '--ack-reason',
      '--keep-dates', '--max-kb'
    ]);
    for (let i = 0; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i++;
        continue;
      }
      if (!args[i].startsWith('-')) {
        rawBundleArg = args[i];
        break;
      }
    }
  }

  if (rawBundleArg) {
    const candidate = path.resolve(cwd, rawBundleArg);
    let bundleRoot = candidate;
    if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'docs', 'okf'))) {
      bundleRoot = path.join(candidate, 'docs', 'okf');
    } else if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'okf'))) {
      bundleRoot = path.join(candidate, 'okf');
    }
    if (fs.existsSync(bundleRoot)) {
      const parentDir = path.dirname(bundleRoot);
      const derivedRoot = path.basename(parentDir).toLowerCase() === 'docs'
        ? path.dirname(parentDir)
        : parentDir;
      return { workspaceRoot: derivedRoot, bundleRoot };
    }
    return { workspaceRoot: cwd, bundleRoot };
  }

  let bundleRoot = path.join(cwd, 'docs', 'okf');
  if (!fs.existsSync(bundleRoot)) {
    bundleRoot = path.join(cwd, 'okf');
  }
  return { workspaceRoot: cwd, bundleRoot };
}

const {
  installHooks,
  parseHookTargets
} = require('./lib/hooks-installer.js');

const {
  bootstrapWorkspace,
  detectActiveAgentRuntime,
  resolveBootstrapHookPlan,
  hasUserGlobalHookInstalled
} = require('./lib/bootstrap.js');

function findBundlesOnOtherBranches(workspaceRoot) {
  const hints = [];
  try {
    const branchesOut = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (!branchesOut) return hints;
    for (const branch of branchesOut.split(/\r?\n/)) {
      const b = branch.trim();
      if (!b) continue;
      for (const candidate of ['docs/okf/index.md', 'okf/index.md']) {
        try {
          execFileSync('git', ['cat-file', '-e', `${b}:${candidate}`], {
            cwd: workspaceRoot,
            stdio: ['ignore', 'ignore', 'ignore']
          });
          const bundleDir = candidate.replace(/\/index\.md$/, '');
          hints.push({ branch: b, bundlePath: bundleDir });
        } catch (e) {}
      }
    }
  } catch (e) {}
  return hints;
}

function printHelp() {
  console.log(`
OKF Maintain (v0.2) — Drift Sync, Concept Verification, Pruning & Skill Updater
Usage: node okf-maintain/scripts/maintain.js [options]

Modes:
  (default)                        Sync drifted concept timestamps, index.md frontier, and log.md (warns on outdated steering unless --sync-steering).
  --check                          Audit mode: preview drift, unindexed concepts, and frontier without mutating files.
  --verify [<concept>...]          Stamp verified: [{ by, at }] on target concepts (or --all-stale / --all).
  --stale-after <days>d|YYYY-MM-DD Set or roll forward stale_after expiration (or 'none' / --clear-stale to remove).
  --prune [prune-options]          Delegate to lifecycle garbage collection (pass --prune --help for details).
  --upgrade [upgrade-options]      Upgrade v0.1 bundles to v0.2 (pass --upgrade --help for details).
  --skills, --upgrade --skills     Pull latest OKF skills from Git and sync all local/global agent skill folders.
  --rotate-log                     Archive older log.md date sections into archive/log-YYYY-MM.md.
  --bootstrap                      Scaffold bundle (if missing), sync steering, install auto-detected hooks, and lint.
  --install-hooks [targets]        Install deterministic OKF hooks (git|claude|antigravity|all; default: all).
  --evaluate [<id> | --latest]     Audit session transcript and passive CLI telemetry.

Options:
  --by, --actor <actor>            Actor identifier for --verify (default: process:okf-maintain -> machine-confirmed; pass human:<id> only on explicit human sign-off).
  --all-stale                      Target all concepts whose stale_after deadline has expired (with --verify).
  --all                            Target all active concepts in the bundle (with --verify).
  --clear-stale                    Remove stale_after from target concept frontmatter.
  --keep-dates <N>                 Number of newest date sections to retain in log.md (default: 10, with --rotate-log).
  --max-kb <N>                     Byte threshold in KB before --rotate-log rotates (default: 32).
  --force                          Rotate log.md even if under --max-kb threshold (with --rotate-log).
  --dry-run                        Alias for --check preview mode.
  --sync-steering                  Rewrite outdated OKF steering notices (AGENTS.md, CLAUDE.md, etc.) to current version.
  --steering <files>               Comma-separated steering filenames to create/update (with --bootstrap).
  --hooks <targets|auto|none>      Hook mode for --bootstrap (auto|git|claude|antigravity|all|none; default: auto).
  --scope <project|user>           Hook install scope for claude/antigravity (default: project, with --bootstrap/--install-hooks).
  --viz                            Regenerate interactive viz.html graph after sync.
  --ack-no-doc-change              Explicitly acknowledge drifted concept(s) require no prose edit and refresh generated.at.
  --ack-reason "<text>"            Optional reason recorded in log.md alongside --ack-no-doc-change.
  --bundle <path>                  Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --json                           Emit structured JSON output.
  -h, --help                       Show this help message and exit.
`);
}

async function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  const isCheckMode = args.includes('--check');
  const isJson = args.includes('--json');
  const withViz = args.includes('--viz');
  const syncSteering = args.includes('--sync-steering');
  const ackNoDocChange = args.includes('--ack-no-doc-change');
  const ackReasonIdx = args.indexOf('--ack-reason');
  const ackReason = (ackReasonIdx !== -1 && args[ackReasonIdx + 1] && !args[ackReasonIdx + 1].startsWith('--'))
    ? args[ackReasonIdx + 1]
    : null;

  if (args.includes('--prune')) {
    const pruneArgs = args.filter(a => a !== '--prune');
    const pruneScript = path.join(__dirname, 'prune.js');
    try {
      execFileSync(process.execPath, [pruneScript, ...pruneArgs], { stdio: 'inherit' });
      process.exit(0);
    } catch (e) {
      process.exit(typeof e.status === 'number' ? e.status : 1);
    }
  }

  if (args.includes('--upgrade') || args.includes('--upgrade-skills') || args.includes('--skills')) {
    const upgradeArgs = args
      .map(a => (a === '--upgrade-skills' ? '--skills' : a))
      .filter(a => a !== '--upgrade');
    const upgradeScript = path.join(__dirname, 'upgrade.js');
    try {
      execFileSync(process.execPath, [upgradeScript, ...upgradeArgs], { stdio: 'inherit' });
      process.exit(0);
    } catch (e) {
      process.exit(typeof e.status === 'number' ? e.status : 1);
    }
  }

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('--rotate-log')) {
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
    process.exit(0);
  }

  if (args.includes('--bootstrap')) {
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
        const siblingLinter = path.resolve(__dirname, '../../okf-lint/scripts/lint.js');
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
      process.exit(res.success && (!lint || lint.passed) ? 0 : 1);
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: err.message }));
      } else {
        console.error(`Error: ${err.message}`);
      }
      process.exit(1);
    }
  }

  if (args.includes('--install-hooks')) {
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
      process.exit(res.success ? 0 : 1);
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: err.message }));
      } else {
        console.error(`Error: ${err.message}`);
      }
      process.exit(1);
    }
  }

  if (args.includes('--verify') || args.includes('--stale-after') || args.includes('--clear-stale')) {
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
      process.exit(1);
    }

    try {
      const verifyResult = verifyConcepts({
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
      const siblingLintScript = path.resolve(__dirname, '..', '..', 'okf-lint', 'scripts', 'lint.js');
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
      return;
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: err.message }));
      } else {
        console.error(`Error: ${err.message}`);
      }
      process.exit(1);
    }
  }

  if (args.includes('--evaluate')) {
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
      return;
    }

    const evalIdx = args.indexOf('--evaluate');
    let conversationId = null;
    if (args[evalIdx + 1] && !args[evalIdx + 1].startsWith('--')) {
      conversationId = args[evalIdx + 1];
    }
    const brainIdx = args.indexOf('--brain-dir');
    const brainDir = (brainIdx !== -1 && args[brainIdx + 1]) ? path.resolve(args[brainIdx + 1]) : undefined;
    const report = evaluateSkillsPerformance({ conversationId, brainDir, telemetryPath: telPath });
    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
      return;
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
    return;
  }

  let actor = 'process:okf-maintain';
  const actorIdx = args.indexOf('--actor');
  if (actorIdx !== -1 && args[actorIdx + 1]) {
    actor = args[actorIdx + 1];
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    const otherBranches = findBundlesOnOtherBranches(workspaceRoot);
    let err = `Error: OKF bundle not found at docs/okf or okf. Path checked: ${bundleRoot}`;
    if (otherBranches.length > 0) {
      const first = otherBranches[0];
      err += `\nHint: An OKF bundle exists on branch '${first.branch}' at '${first.bundlePath}/'. To bring it onto this branch, run: git checkout ${first.branch} -- ${first.bundlePath}`;
    }
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: err, otherBranches }));
    } else {
      console.error(err);
    }
    process.exit(1);
  }

  // Auto-sync index.html and skill mirrors when running inside the okf-skills repository
  const repoSyncScript = path.join(workspaceRoot, 'scripts', 'sync-skills.js');
  if (!isCheckMode && fs.existsSync(repoSyncScript) && fs.existsSync(path.join(workspaceRoot, 'index.html'))) {
    try {
      execFileSync(process.execPath, [repoSyncScript], { cwd: workspaceRoot, stdio: 'ignore' });
    } catch (e) {}
  }

  const conceptFiles = walkConceptFiles(bundleRoot);
  const healedAssetConcepts = !isCheckMode ? healStaleHashedAssetBindings(conceptFiles, workspaceRoot, bundleRoot) : [];
  // 1. Analyze concepts for drift and documented resources
  const {
    documentedResources,
    driftedConcepts,
    staleConcepts,
    allConceptRecords,
    recordByAbsKey,
    driftedByAbsKey
  } = analyzeConceptDrift({
    conceptFiles,
    bundleRoot,
    workspaceRoot,
    healedAssetConcepts
  });

  // 2. Scan workspace for undocumented frontier files
  const frontierList = scanWorkspaceFiles(workspaceRoot, workspaceRoot, documentedResources, [], null, bundleRoot);

  // Check if index.md has unlisted frontier files or unindexed active concepts
  const indexPath = path.join(bundleRoot, 'index.md');
  const missingFrontierInIndex = [];
  if (fs.existsSync(indexPath)) {
    const bundleMarkdownLower = collectBundleMarkdownLower(bundleRoot);
    for (const f of frontierList) {
      if (!isAcknowledgedInBundle(f.path, bundleMarkdownLower)) {
        missingFrontierInIndex.push(f.path);
      }
    }
  }
  const unindexedRecords = findUnindexedConcepts(indexPath, allConceptRecords);
  const unindexedConcepts = unindexedRecords.map(r => r.file);

  // 3. Inspect steering notice files across all supported agents
  const steeringFilesToCheck = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.windsurfrules', '.clinerules', 'GEMINI.md'];
  const outdatedSteeringFiles = [];
  for (const sName of steeringFilesToCheck) {
    const sPath = path.join(workspaceRoot, sName);
    const res = inspectAndSyncSteeringFile(sPath, workspaceRoot, bundleRoot, TARGET_STEERING_VERSION, true);
    if (res.outdated) {
      outdatedSteeringFiles.push(sName);
    }
  }

  if (isCheckMode) {
    const clean =
      driftedConcepts.length === 0 &&
      missingFrontierInIndex.length === 0 &&
      unindexedConcepts.length === 0 &&
      outdatedSteeringFiles.length === 0;
    if (isJson) {
      console.log(JSON.stringify({
        success: clean,
        inSync: clean,
        bundleRoot,
        drifted: driftedConcepts,
        stale: staleConcepts,
        unindexedFrontier: missingFrontierInIndex,
        unindexedConcepts,
        outdatedSteering: outdatedSteeringFiles
      }, null, 2));
    } else {
      console.log(`OKF Maintenance Audit: ${bundleRoot}`);
      console.log(`----------------------------------------`);
      console.log(`Concepts checked:    ${conceptFiles.length}`);
      console.log(`Drifted concepts:    ${driftedConcepts.length}`);
      console.log(`Stale concepts:      ${staleConcepts.length}`);
      console.log(`Unindexed concepts:  ${unindexedConcepts.length}`);
      console.log(`Unindexed frontier:  ${missingFrontierInIndex.length}`);
      console.log(`Outdated steering:   ${outdatedSteeringFiles.length}`);
      console.log(`----------------------------------------`);
      if (driftedConcepts.length > 0) {
        console.log(`Drifted concepts:`);
        driftedConcepts.forEach(d => console.log(`  - ${d.file} (resource ${d.resource} updated on ${d.gitTime})`));
      }
      if (unindexedConcepts.length > 0) {
        console.log(`Unindexed active concepts:`);
        unindexedConcepts.forEach(c => console.log(`  - ${c}`));
      }
      if (missingFrontierInIndex.length > 0) {
        console.log(`Unindexed frontier files:`);
        missingFrontierInIndex.forEach(f => console.log(`  - ${f}`));
      }
      if (outdatedSteeringFiles.length > 0) {
        console.log(`Outdated steering files:`);
        outdatedSteeringFiles.forEach(s => console.log(`  - ${s} (outdated or missing Pre-Work / Pre-Completion Gate; run okf-maintain --sync-steering (after user approval) to sync)`));
      }
    }
    process.exit(clean ? 0 : 1);
  }

  // 3. Execution / Sync Mode
  const logEntries = [];
  const maintainParts = [];
  const updatedFiles = [];

  // 3a. Sync steering notice files only when explicitly requested via --sync-steering
  const updatedSteering = [];
  const skippedSteering = [];
  if (syncSteering) {
    for (const sName of steeringFilesToCheck) {
      const sPath = path.join(workspaceRoot, sName);
      const res = inspectAndSyncSteeringFile(sPath, workspaceRoot, bundleRoot, TARGET_STEERING_VERSION, false);
      if (res.updated) {
        updatedSteering.push(sName);
      } else if (res.skippedCustomContent) {
        skippedSteering.push({ file: sName, unexpectedHeadings: res.unexpectedHeadings || [] });
      }
    }
    if (updatedSteering.length > 0) {
      maintainParts.push(`steering \`${updatedSteering.join(', ')}\` -> v${TARGET_STEERING_VERSION}`);
    }
  }

  const syncDate = new Date();
  const nowISO = syncDate.toISOString();
  const dateStr = nowISO.slice(0, 10);

  // 3b. Update timestamps for drifted concepts — guard against silent rubber-stamping unless concept was edited or --ack-no-doc-change was passed
  const updatedConceptPaths = [];
  const skippedUneditedDrift = [];
  const allowedAbsKeys = resolveDriftGuardApprovals({
    driftedConcepts,
    driftedByAbsKey,
    recordByAbsKey,
    workspaceRoot,
    ackNoDocChange
  });

  for (const drift of driftedConcepts) {
    const absKey = path.resolve(drift.fullPath).toLowerCase();
    if (!allowedAbsKeys.has(absKey)) {
      skippedUneditedDrift.push({
        file: drift.file,
        resource: drift.resource,
        gitTime: drift.gitTime
      });
      continue;
    }

    const ok = updateConceptTimestamp(drift.fullPath, nowISO, actor, syncDate);
    if (ok) {
      updatedFiles.push(drift.file);
      updatedConceptPaths.push(drift.fullPath);
    }
  }
  for (const fullP of updatedConceptPaths) {
    try {
      fs.utimesSync(fullP, syncDate, syncDate);
    } catch (e) {}
  }
  if (updatedFiles.length > 0) {
    if (ackNoDocChange) {
      const reasonSuffix = ackReason ? `: ${ackReason}` : '';
      maintainParts.push(`timestamps (${updatedFiles.length}, --ack-no-doc-change${reasonSuffix}): ${updatedFiles.join(', ')}`);
    } else {
      maintainParts.push(`timestamps (${updatedFiles.length}): ${updatedFiles.join(', ')}`);
    }
  }

  // 3c. Auto-index unindexed active concepts and update index.md frontier
  let conceptsIndexed = false;
  let indexUpdated = false;
  let frontierDelta = { updated: false, added: 0, removed: 0, alreadyListed: 0 };
  if (fs.existsSync(indexPath)) {
    conceptsIndexed = updateIndexConcepts(indexPath, unindexedRecords);
    if (conceptsIndexed) {
      maintainParts.push(`indexed (${unindexedRecords.length}): ${unindexedConcepts.join(', ')}`);
    }
    frontierDelta = updateIndexFrontier(indexPath, frontierList, documentedResources, workspaceRoot);
    indexUpdated = Boolean(frontierDelta && frontierDelta.updated);
    if (indexUpdated) {
      maintainParts.push(
        `frontier (+${frontierDelta.added} new, -${frontierDelta.removed} removed, ${frontierDelta.alreadyListed} already listed)`
      );
    }
  }

  // 3d. Record in log.md
  if (maintainParts.length > 0) {
    logEntries.push(`\`okf-maintain\`: ${maintainParts.join('; ')}.`);
  }
  const logPath = path.join(bundleRoot, 'log.md');
  let logUpdated = false;
  if (logEntries.length > 0 && fs.existsSync(logPath)) {
    logUpdated = appendLogEntry(logPath, logEntries, dateStr);
  }

  // 3e. Regenerate visualizer only when explicitly requested via --viz
  let vizGenerated = false;
  const siblingVizScript = path.resolve(__dirname, '..', '..', 'okf-visualize', 'scripts', 'visualize.js');
  const workspaceVizScript = path.join(workspaceRoot, 'okf-visualize', 'scripts', 'visualize.js');
  const vizScript = fs.existsSync(siblingVizScript) ? siblingVizScript : workspaceVizScript;
  if (withViz && fs.existsSync(vizScript)) {
    try {
      execFileSync(process.execPath, [vizScript, '--bundle', bundleRoot, '--no-open'], {
        cwd: workspaceRoot,
        stdio: 'ignore',
        env: { ...process.env, OKF_INTERNAL_CALL: '1' }
      });
      vizGenerated = true;
    } catch (e) {}
  }

  // 3f. Verify conformance in-process via okf-lint if available (check sibling skill dir first, then workspaceRoot)
  let lintPassed = true;
  const siblingLintScript = path.resolve(__dirname, '..', '..', 'okf-lint', 'scripts', 'lint.js');
  const workspaceLintScript = path.join(workspaceRoot, 'okf-lint', 'scripts', 'lint.js');
  const lintScript = fs.existsSync(siblingLintScript) ? siblingLintScript : workspaceLintScript;
  if (fs.existsSync(lintScript)) {
    try {
      const lintMod = require(lintScript);
      if (lintMod && typeof lintMod.scanAndLint === 'function') {
        if (typeof lintMod.resetGitCaches === 'function') lintMod.resetGitCaches();
        const lintRes = lintMod.scanAndLint(bundleRoot, bundleRoot, workspaceRoot, false, false);
        lintPassed = Boolean(lintRes && Array.isArray(lintRes.errors) && lintRes.errors.length === 0);
      } else {
        execFileSync(process.execPath, [lintScript, '--bundle', bundleRoot], {
          cwd: workspaceRoot,
          stdio: 'ignore',
          env: { ...process.env, OKF_INTERNAL_CALL: '1' }
        });
        lintPassed = true;
      }
    } catch (e) {
      lintPassed = false;
    }
  }

  const nudgeLine = checkSessionAnomaliesForNudge(workspaceRoot, args);
  const durationMs = Date.now() - startTime;
  const anomalies = [];
  if (durationMs > 4000) anomalies.push('slow_exec');
  if (!lintPassed) anomalies.push('lint_error');
  if (skippedUneditedDrift.length > 0) anomalies.push('unedited_drift_blocked');

  if (isJson) {
    console.log(JSON.stringify({
      success: true,
      bundleRoot,
      updatedConcepts: updatedFiles,
      skippedUneditedDrift,
      rubberStampGuardTriggered: skippedUneditedDrift.length > 0,
      ackNoDocChange,
      indexedConcepts: conceptsIndexed ? unindexedConcepts : [],
      indexFrontierUpdated: indexUpdated,
      frontierDelta,
      steeringUpdated: updatedSteering,
      skippedSteering,
      outdatedSteering: syncSteering ? skippedSteering.map(s => s.file) : outdatedSteeringFiles,
      logUpdated,
      vizGenerated,
      lintPassed
    }, null, 2));
  } else {
    const frontierSummary = indexUpdated
      ? `Yes (+${frontierDelta.added} new, -${frontierDelta.removed} removed, ${frontierDelta.alreadyListed} already listed)`
      : 'Up to date';
    console.log(`OKF Maintenance Sync Complete 🎉`);
    console.log(`----------------------------------------`);
    console.log(`Concepts synchronized: ${updatedFiles.length}`);
    if (skippedUneditedDrift.length > 0) {
      console.log(`Concepts blocked:      ${skippedUneditedDrift.length} (unedited drift — see Drift Guard warning below)`);
    }
    console.log(`Concepts indexed:      ${conceptsIndexed ? unindexedConcepts.length : 'Up to date'}`);
    console.log(`Frontier updated:       ${frontierSummary}`);
    const steeringStatusText = updatedSteering.length > 0
      ? (skippedSteering.length > 0
        ? `${updatedSteering.join(', ')} (skipped ${skippedSteering.length} custom: ${skippedSteering.map(s => s.file).join(', ')})`
        : updatedSteering.join(', '))
      : (skippedSteering.length > 0
        ? `Skipped (${skippedSteering.length} custom headings: ${skippedSteering.map(s => s.file).join(', ')})`
        : (!syncSteering && outdatedSteeringFiles.length > 0
          ? `Skipped (${outdatedSteeringFiles.length} outdated: ${outdatedSteeringFiles.join(', ')})`
          : 'Up to date'));
    console.log(`Steering updated:       ${steeringStatusText}`);
    console.log(`Log recorded:           ${logUpdated ? 'Yes' : 'Up to date'}`);
    if (withViz) console.log(`Visualization updated:  ${vizGenerated ? 'Yes' : 'N/A'}`);
    console.log(`Lint verification:      ${lintPassed ? 'Passed' : 'Failed'}`);
    console.log(`----------------------------------------`);
    if (skippedSteering.length > 0) {
      console.log(`⚠️  Skipped steering sync to preserve custom/non-template headings:`);
      for (const s of skippedSteering) {
        console.log(`  - ${s.file}: unexpected heading(s) [${s.unexpectedHeadings.join(', ')}] — reconcile manually so custom sections are not overwritten.`);
      }
    }
    if (!syncSteering && outdatedSteeringFiles.length > 0) {
      console.log(`ℹ️  Outdated steering file(s) not modified automatically (${outdatedSteeringFiles.join(', ')}). Re-run with --sync-steering after user approval to update them.`);
    }
    if (skippedUneditedDrift.length > 0) {
      console.log(`⚠️  [OKF Drift Guard] Skipped timestamp sync for ${skippedUneditedDrift.length} drifted concept(s) whose content was not edited:`);
      for (const s of skippedUneditedDrift) {
        console.log(`  - ${s.file} (resource ${s.resource} updated on ${s.gitTime})`);
      }
      console.log(`   Update the concept's prose/frontmatter to reflect the code change, or re-run with --ack-no-doc-change [--ack-reason "<why>"] if no documentation update is needed.`);
    }
    if (nudgeLine) {
      console.log(nudgeLine);
    }
    if (fs.existsSync(logPath)) {
      try {
        const logSize = fs.statSync(logPath).size;
        if (logSize > 50 * 1024) {
          console.log(`ℹ️  log.md is ${(logSize / 1024).toFixed(1)} KB. Consider running 'node okf-maintain/scripts/maintain.js --rotate-log' to archive older entries.`);
        }
      } catch (e) {}
    }
  }

  recordTelemetry({
    skill: 'okf-maintain',
    workspaceRoot,
    mode: 'sync',
    updatedCount: updatedFiles.length,
    blockedCount: skippedUneditedDrift.length,
    frontierCount: frontierList.length,
    lintPassed,
    durationMs,
    anomalies
  }, args);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  inspectAndSyncSteeringFile,
  buildSteeringDirectivesBlock,
  resolveSkillsBase,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings,
  findUnindexedConcepts,
  updateIndexConcepts,
  getRepoCommitTimeMap,
  hasConceptSemanticEdit,
  recordTelemetry,
  evaluateSkillsPerformance,
  updateConceptVerification,
  verifyConcepts,
  loadGitignorePatterns,
  isAcknowledgedInBundle,
  isBoilerplateFrontierFile,
  rotateLogFile,
  isLogArchiveFile,
  installHooks,
  parseHookTargets,
  bootstrapWorkspace,
  detectActiveAgentRuntime,
  resolveBootstrapHookPlan,
  hasUserGlobalHookInstalled
};
