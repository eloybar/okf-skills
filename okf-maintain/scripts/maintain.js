const path = require('path');
const { execFileSync } = require('child_process');

const {
  parseFrontmatter,
  resolveWorkspaceAndBundle: resolveWorkspaceAndBundleCore,
  resolveTelemetryPath,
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
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile,
  resolveSkillsBase,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings
} = require('./lib/steering.js');
const { installHooks, parseHookTargets } = require('./lib/hooks-installer.js');
const {
  bootstrapWorkspace,
  detectActiveAgentRuntime,
  resolveBootstrapHookPlan,
  hasUserGlobalHookInstalled
} = require('./lib/bootstrap.js');
const {
  runRotateLogCommand,
  runBootstrapCommand,
  runInstallHooksCommand,
  runVerifyCommand,
  runEvaluateCommand
} = require('./lib/maintain-subcommands.js');
const { runMaintainSync } = require('./lib/maintain-sync.js');

const {
  checkSessionAnomaliesForNudge,
  evaluateSkillsPerformance
} = createTelemetryNudge({ resolveTelemetryPath });

const {
  getRepoCommitTimeMap,
  isCoModifiedInLatestCommit,
  getEffectiveConceptTime,
  getResourceEffectiveModifiedISO,
  hasConceptSemanticEdit
} = createGitDrift({ parseFrontmatter, isReservedBundleFile });

const {
  isBoilerplateFrontierFile,
  healStaleHashedAssetBindings,
  loadGitignorePatterns,
  scanWorkspaceFiles,
  walkConceptFiles,
  collectBundleMarkdownLower,
  isAcknowledgedInBundle,
  updateIndexFrontier,
  appendLogEntry,
  findUnindexedConcepts,
  updateIndexConcepts
} = createFrontier({ parseFrontmatter, resolveResourceLocalPath });

const {
  updateConceptTimestamp,
  updateConceptVerification,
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
  return resolveWorkspaceAndBundleCore(args, {
    valueFlags: [
      '--bundle', '--actor', '--by', '--stale-after', '--telemetry',
      '--brain-dir', '--user', '--agent', '--home', '--source', '--ack-reason',
      '--keep-dates', '--max-kb'
    ],
    positionalDisabledFlags: ['--verify', '--stale-after', '--clear-stale', '--evaluate']
  });
}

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

function delegateChildScript(scriptName, childArgs) {
  const scriptPath = path.join(__dirname, scriptName);
  try {
    execFileSync(process.execPath, [scriptPath, ...childArgs], { stdio: 'inherit' });
    return 0;
  } catch (e) {
    return typeof e.status === 'number' ? e.status : 1;
  }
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
    process.exit(delegateChildScript('prune.js', args.filter(a => a !== '--prune')));
  }

  if (args.includes('--upgrade') || args.includes('--upgrade-skills') || args.includes('--skills')) {
    const upgradeArgs = args
      .map(a => (a === '--upgrade-skills' ? '--skills' : a))
      .filter(a => a !== '--upgrade');
    process.exit(delegateChildScript('upgrade.js', upgradeArgs));
  }

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('--rotate-log')) {
    process.exit(runRotateLogCommand({ args, isCheckMode, isJson, resolveWorkspaceAndBundle }));
  }

  if (args.includes('--bootstrap')) {
    process.exit(runBootstrapCommand({ args, isCheckMode, isJson, scriptsDir: __dirname }));
  }

  if (args.includes('--install-hooks')) {
    process.exit(runInstallHooksCommand({ args, isCheckMode, isJson, resolveWorkspaceAndBundle }));
  }

  if (args.includes('--verify') || args.includes('--stale-after') || args.includes('--clear-stale')) {
    const code = runVerifyCommand({
      args,
      isJson,
      resolveWorkspaceAndBundle,
      verifyConcepts,
      scriptsDir: __dirname
    });
    if (code !== 0) process.exit(code);
    return;
  }

  if (args.includes('--evaluate')) {
    const code = runEvaluateCommand({ args, isJson, evaluateSkillsPerformance });
    if (code !== 0) process.exit(code);
    return;
  }

  const exitCode = runMaintainSync({
    args,
    startTime,
    isCheckMode,
    isJson,
    withViz,
    syncSteering,
    ackNoDocChange,
    ackReason,
    scriptsDir: __dirname,
    resolveWorkspaceAndBundle,
    findBundlesOnOtherBranches,
    healStaleHashedAssetBindings,
    analyzeConceptDrift,
    resolveDriftGuardApprovals,
    walkConceptFiles,
    scanWorkspaceFiles,
    collectBundleMarkdownLower,
    isAcknowledgedInBundle,
    findUnindexedConcepts,
    updateIndexConcepts,
    updateIndexFrontier,
    updateConceptTimestamp,
    appendLogEntry,
    checkSessionAnomaliesForNudge
  });
  if (isCheckMode || exitCode !== 0) {
    process.exit(exitCode);
  }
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
