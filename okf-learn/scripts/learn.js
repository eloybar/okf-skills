const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseFrontmatter,
  resolveWorkspaceAndBundle: resolveWorkspaceAndBundleCore,
  resolveTelemetryPath,
  recordTelemetry
} = require('./lib/okf-core.js');

const {
  resolveSkillLearningsPath,
  resolveLearnStatePath,
  recordSkillLearning,
  archiveFileBeforeClear,
  evaluateSkillsPerformance
} = require('./lib/performance-evaluator.js');

const {
  runCorpusModes,
  printAuditReport
} = require('./lib/learn-cli-modes.js');

function resolveWorkspaceAndBundle(args) {
  return resolveWorkspaceAndBundleCore(args, { allowPositional: false });
}

const { isPureOkfShellCommand } = require('./lib/shell-classifier.js');
const { createBundleRemediation } = require('./lib/bundle-remediation.js');
const { createTranscriptAnalyzer } = require('./lib/transcript-analyzer.js');
const {
  resolveWarehouseDir,
  indexCorpus,
  computeCohortReport,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore,
  assignDatasetSplits
} = require('./lib/corpus-warehouse.js');
const {
  loadJudgments,
  recordJudgment,
  buildStratifiedJudgeQueue
} = require('./lib/judge-pipeline.js');
const {
  sanitizeTextForPublicEval,
  mineEvalCandidates
} = require('./lib/eval-miner.js');

const {
  inferWorkspaceFromPath,
  getCachedBundleConcepts,
  isRootHygieneQueryTarget,
  isQueryMissResolvedInBundle,
  bindSourceToConcept
} = createBundleRemediation({ parseFrontmatter });

const {
  measureOkfContextBlockBytes,
  isUserCorrectionTurn,
  collectWorkspaceConceptHints,
  hasConceptCitation,
  analyzeSingleTranscript,
  discoverTranscriptCandidates
} = createTranscriptAnalyzer({ inferWorkspaceFromPath, getCachedBundleConcepts, isRootHygieneQueryTarget, isQueryMissResolvedInBundle });

function printHelp() {
  console.log(`
OKF Learn (v0.2) — Session Transcript & Telemetry Self-Improvement Engine
Usage: node okf-learn/scripts/learn.js [<conversation-id> | --latest] [options]

Modes:
  --latest (or no args)            Evaluate the most recent post-reset coding session + ~/.okf/telemetry.jsonl.
  <conversation-id>                Evaluate a specific conversation transcript ID or .jsonl path.
  --recent [N]                     Summarize the last N (default 5) substantive post-reset sessions.
  --bind <file> --concept <md>     Add <file> to <md>'s sources: frontmatter and refresh generated.at.
  --note "<msg>" [--skill <name>]  Append a cross-repo skill improvement item to ~/.okf/skill-learnings.jsonl.
  --clear-notes                    Clear queued notes in ~/.okf/skill-learnings.jsonl.
  --reset                          Clear telemetry, skill notes, and advance the ~/.okf/learn-state.json watermark.
  --corpus                         Incrementally index all conversations and emit cohort efficacy & cluster report.
  --index-corpus [--quiet]         Incrementally update ~/.okf/warehouse/corpus-index.json only.
  --judge-queue [--limit N]        Emit stratified LLM-as-a-Judge evidence packets (or run --judge-cmd "<cmd>").
  --record-judgment <json|file>    Validate and append a judgment record into ~/.okf/warehouse/judgments.jsonl.
  --mine-eval [--out <path>]       Export sanitized eval candidates to ~/.okf/warehouse/mined-eval-candidates.json.

Options:
  --bundle <path>                  Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --workspace <path>               Filter --latest / --recent and telemetry to a specific workspace path.
  --all-workspaces                 Discover transcripts across all workspaces (default outside okf-skills is current workspace).
  --warehouse <dir>                Custom warehouse directory (default: ~/.okf/warehouse).
  --force-reindex                  Re-analyze all transcripts instead of using cached mtime entries.
  --brain-dir <path>               Custom transcript root directory.
  --exclude <conversation-id>      Exclude a specific conversation ID from --latest / --recent discovery.
  --json                           Emit structured JSON report.
  -h, --help                       Show this help message and exit.
`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const isJson = args.includes('--json');
  const telPath = resolveTelemetryPath(args) || path.join(os.homedir(), '.okf', 'telemetry.jsonl');
  const learningsPath = resolveSkillLearningsPath(args);
  const statePath = resolveLearnStatePath(args, telPath);

  if (args.includes('--clear-notes')) {
    try {
      const dir = path.dirname(learningsPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(learningsPath, '', 'utf8');
    } catch (e) {}
    if (isJson) {
      console.log(JSON.stringify({ success: true, clearedNotes: true, learningsPath }, null, 2));
    } else {
      console.log('✓ OKF skill learnings queue cleared.');
    }
    return;
  }

  if (args.includes('--reset')) {
    const resetAt = new Date().toISOString();
    let archivedTelemetryPath = null;
    let archivedLearningsPath = null;
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      archivedTelemetryPath = archiveFileBeforeClear(telPath);
      fs.writeFileSync(telPath, '', 'utf8');
      if (fs.existsSync(learningsPath)) {
        archivedLearningsPath = archiveFileBeforeClear(learningsPath);
        fs.writeFileSync(learningsPath, '', 'utf8');
      }
      const stateDir = path.dirname(statePath);
      if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify({ resetAt }, null, 2) + '\n', 'utf8');
    } catch (e) {}
    if (isJson) {
      console.log(JSON.stringify({
        success: true,
        reset: true,
        resetAt,
        telemetryPath: telPath,
        learningsPath,
        archivedTelemetryPath,
        archivedLearningsPath,
        statePath
      }, null, 2));
    } else {
      const backupMsg = archivedTelemetryPath || archivedLearningsPath
        ? ' (archived prior logs to .prev.jsonl)'
        : '';
      console.log(`✓ OKF telemetry log, skill learnings queue, and session history watermark cleared${backupMsg}.`);
    }
    return;
  }

  const noteIdx = args.indexOf('--note');
  if (noteIdx !== -1 && args[noteIdx + 1]) {
    const { workspaceRoot } = resolveWorkspaceAndBundle(args);
    const skillIdx = args.indexOf('--skill');
    const catIdx = args.indexOf('--category');
    const res = recordSkillLearning(
      {
        workspaceRoot,
        skill: skillIdx !== -1 && args[skillIdx + 1] ? args[skillIdx + 1] : 'okf-skills',
        category: catIdx !== -1 && args[catIdx + 1] ? args[catIdx + 1] : 'general',
        message: args[noteIdx + 1]
      },
      args
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`✓ Queued skill learning note for [${res.note.skill}] in ${res.learningsPath}`);
    }
    return;
  }

  const bindIdx = args.indexOf('--bind');
  const conceptIdx = args.indexOf('--concept');
  if (bindIdx !== -1 && args[bindIdx + 1] && conceptIdx !== -1 && args[conceptIdx + 1]) {
    const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
    const res = bindSourceToConcept({
      workspaceRoot,
      bundleRoot,
      filePath: args[bindIdx + 1],
      conceptRelPath: args[conceptIdx + 1]
    });
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.bound) {
      console.log(`✓ Bound '${res.file}' into concept '${res.concept}'.`);
    } else {
      console.log(`ℹ '${res.file}' is already bound in '${res.concept}'.`);
    }
    return;
  }

  const warehouseDir = resolveWarehouseDir(args);
  const getOptVal = (flag) => {
    const idx = args.indexOf(flag);
    return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
  };

  if (args.includes('--record-judgment')) {
    const rawArg = getOptVal('--record-judgment');
    if (!rawArg) {
      console.error('Missing JSON string or file path for --record-judgment.');
      process.exit(1);
    }
    const payloadText = fs.existsSync(rawArg) ? fs.readFileSync(rawArg, 'utf8') : rawArg;
    const saved = recordJudgment(warehouseDir, JSON.parse(payloadText));
    if (isJson) console.log(JSON.stringify({ success: true, judgment: saved }, null, 2));
    else console.log(`✓ Recorded judgment for ${saved.conversationId}: ${saved.okfAttribution} / ${saved.rootCauseBucket}`);
    return;
  }

  if (runCorpusModes({
    args,
    isJson,
    telPath,
    warehouseDir,
    analyzeSingleTranscript,
    discoverTranscriptCandidates
  })) {
    return;
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
  let conversationId = null;
  const convFlagIdx = args.indexOf('--conversation');
  const evalFlagIdx = args.indexOf('--evaluate');
  const excludeIdx = args.indexOf('--exclude');
  const excludeConversationId = (excludeIdx !== -1 && args[excludeIdx + 1]) ? args[excludeIdx + 1] : undefined;

  let recentLimit = 0;
  const recentIdx = args.indexOf('--recent');
  if (recentIdx !== -1) {
    const nextArg = args[recentIdx + 1];
    if (nextArg && !nextArg.startsWith('--') && /^\d+$/.test(nextArg)) {
      recentLimit = parseInt(nextArg, 10);
    } else {
      recentLimit = 5;
    }
  }

  if (convFlagIdx !== -1 && args[convFlagIdx + 1] && !args[convFlagIdx + 1].startsWith('--')) {
    conversationId = args[convFlagIdx + 1];
  } else if (evalFlagIdx !== -1 && args[evalFlagIdx + 1] && !args[evalFlagIdx + 1].startsWith('--')) {
    conversationId = args[evalFlagIdx + 1];
  } else {
    const flagsWithVal = new Set([
      '--brain-dir',
      '--bundle',
      '--telemetry',
      '--learnings',
      '--state',
      '--conversation',
      '--evaluate',
      '--bind',
      '--concept',
      '--note',
      '--skill',
      '--category',
      '--exclude',
      '--workspace',
      '--warehouse',
      '--limit',
      '--judge-cmd',
      '--record-judgment',
      '--out'
    ]);
    for (let i = 0; i < args.length; i++) {
      if (flagsWithVal.has(args[i])) {
        i++;
        continue;
      }
      if (args[i] === '--recent') {
        if (args[i + 1] && /^\d+$/.test(args[i + 1])) i++;
        continue;
      }
      if (!args[i].startsWith('--')) {
        conversationId = args[i];
        break;
      }
    }
  }

  const brainIdx = args.indexOf('--brain-dir');
  const brainDir = (brainIdx !== -1 && args[brainIdx + 1]) ? path.resolve(args[brainIdx + 1]) : undefined;
  const allWorkspaces = args.includes('--all-workspaces');
  const wsFlagIdx = args.indexOf('--workspace');
  const explicitWorkspaceFilter = (wsFlagIdx !== -1 && args[wsFlagIdx + 1] && !args[wsFlagIdx + 1].startsWith('--'))
    ? path.resolve(args[wsFlagIdx + 1])
    : undefined;
  const report = evaluateSkillsPerformance({
    conversationId,
    excludeConversationId,
    recentLimit,
    brainDir,
    allWorkspaces,
    workspaceFilter: explicitWorkspaceFilter,
    telemetryPath: telPath,
    skillLearningsPath: learningsPath,
    statePath,
    workspaceRoot,
    bundleRoot
  });

  if (isJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  printAuditReport(report);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  evaluateSkillsPerformance,
  analyzeSingleTranscript,
  discoverTranscriptCandidates,
  isUserCorrectionTurn,
  hasConceptCitation,
  collectWorkspaceConceptHints,
  isRootHygieneQueryTarget,
  isPureOkfShellCommand,
  measureOkfContextBlockBytes,
  bindSourceToConcept,
  recordTelemetry,
  recordSkillLearning,
  resolveSkillLearningsPath,
  resolveWarehouseDir,
  indexCorpus,
  computeCohortReport,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore,
  assignDatasetSplits,
  loadJudgments,
  recordJudgment,
  buildStratifiedJudgeQueue,
  sanitizeTextForPublicEval,
  mineEvalCandidates
};
