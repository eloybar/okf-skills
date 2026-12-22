#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');

const learnMod = require('./learn.js');
const {
  resolveWarehouseDir,
  indexCorpus,
  computeCohortReport,
  atomicWriteJson
} = require('./lib/corpus-warehouse.js');
const { loadJudgments } = require('./lib/judge-pipeline.js');
const {
  loadConvergenceState,
  saveConvergenceState,
  loadExperiments,
  recordExperiment,
  evaluateConvergenceStatus,
  selectNextHypothesis,
  evaluateCandidateVerdict,
  evaluateCanaryHealth,
  buildAntigravityDispatchPayload
} = require('./lib/convergence-engine.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function printHelp() {
  console.log(`
OKF Autonomous Self-Improvement Controller
Usage: node okf-learn/scripts/self-improve.js [mode] [options]

Modes:
  --status                  Index corpus, run offline eval, and show convergence status.
  --propose                 Save baseline eval snapshot and emit the single next hypothesis.
  --verify-candidate        Run Gate 1 (check:js, test, sync, lint) + Gate 2 (eval) and emit verdict.
  --check-canary            Run Gate 3 live telemetry cohort check for --version <ver>.
  --wake                    Manually transition dormant -> active and reset patience.
  --dispatch-antigravity    POST CreateConversation to local Antigravity LS when active.

Options:
  --warehouse <dir>         Override warehouse path (default: ~/.okf/warehouse).
  --baseline <path>         Baseline eval snapshot JSON path for --verify-candidate.
  --hypothesis "<text>"     Hypothesis text recorded with --verify-candidate --record.
  --cluster "<id>"          Failure cluster ID recorded with --verify-candidate --record.
  --simplification          Evaluate candidate under Occam's Razor simplification rule.
  --record                  Persist verdict into experiments.jsonl and convergence-state.json.
  --version <ver>           Target okfVersion for --check-canary.
  --reason "<text>"         Reason text for --wake.
  --model <alias>           Model alias for --dispatch-antigravity (default: pro).
  --dry-run                 Print dispatch payload without calling Antigravity LS.
  --json                    Emit structured JSON output.
  -h, --help                Show this help message and exit.
`);
}

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
}

function runEvalSubprocess(repoRoot = REPO_ROOT) {
  const evalScript = path.join(repoRoot, 'scripts', 'eval-okf.js');
  if (!fs.existsSync(evalScript)) return null;
  const res = spawnSync(process.execPath, [evalScript, '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, OKF_DISABLE_TELEMETRY: '1' }
  });
  if (!res.stdout) return null;
  try {
    return JSON.parse(res.stdout);
  } catch (e) {
    return null;
  }
}

function runGate1Checks(repoRoot = REPO_ROOT) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const commands = [
    [npmCmd, ['run', 'check:js']],
    [npmCmd, ['test']],
    [npmCmd, ['run', 'okf:sync:check']],
    [npmCmd, ['run', 'okf:lint:drift']]
  ];
  const steps = [];
  for (const [cmd, cmdArgs] of commands) {
    const res = spawnSync(cmd, cmdArgs, {
      cwd: repoRoot,
      encoding: 'utf8',
      shell: process.platform === 'win32'
    });
    const ok = res.status === 0;
    steps.push({ command: `${cmd} ${cmdArgs.join(' ')}`, ok, status: res.status });
    if (!ok) {
      return { passed: false, steps };
    }
  }
  return { passed: true, steps };
}

function postCreateConversation(lsAddress, csrfToken, payload) {
  return new Promise((resolve, reject) => {
    const [host, portStr] = String(lsAddress).split(':');
    const port = parseInt(portStr, 10) || 80;
    const body = JSON.stringify(payload);
    const req = http.request({
      hostname: host,
      port,
      path: '/product.v1.ConversationService/CreateConversation',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken || ''
      },
      timeout: 15000
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            resolve({ raw: data });
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 300)}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.write(body);
    req.end();
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const isJson = args.includes('--json');
  const warehouseDir = resolveWarehouseDir(args);

  if (args.includes('--wake')) {
    const state = loadConvergenceState(warehouseDir);
    state.mode = 'active';
    state.patienceCount = 0;
    state.lastReason = getFlagValue(args, '--reason') || 'Manual wakeup via --wake.';
    state.lastTransitionAt = new Date().toISOString();
    const saved = saveConvergenceState(warehouseDir, state);
    if (isJson) console.log(JSON.stringify({ success: true, state: saved }, null, 2));
    else console.log(`✓ Convergence engine awakened: mode=${saved.mode} (${saved.lastReason})`);
    return;
  }

  if (args.includes('--verify-candidate')) {
    const baselinePath = getFlagValue(args, '--baseline') || path.join(warehouseDir, 'current-baseline.json');
    if (!fs.existsSync(baselinePath)) {
      console.error(`Baseline eval snapshot not found at '${baselinePath}'. Run --propose first or pass --baseline.`);
      process.exit(1);
    }
    const baselineEval = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const gate1 = runGate1Checks(REPO_ROOT);
    const candidateEval = runEvalSubprocess(REPO_ROOT);
    if (!candidateEval) {
      console.error('Failed to execute scripts/eval-okf.js.');
      process.exit(1);
    }
    const state = loadConvergenceState(warehouseDir);
    const isSimplification = args.includes('--simplification');
    const verdict = evaluateCandidateVerdict({
      baselineEval,
      candidateEval,
      gate1Passed: gate1.passed,
      isSimplification,
      acceptedSoFar: state.acceptedCount
    });
    let recordedExp = null;
    if (args.includes('--record')) {
      recordedExp = recordExperiment(warehouseDir, {
        clusterId: getFlagValue(args, '--cluster') || 'manual',
        hypothesis: getFlagValue(args, '--hypothesis') || 'candidate evaluation',
        cycleType: isSimplification ? 'simplification' : 'optimization',
        decision: verdict.decision,
        reason: verdict.reason,
        valDelta: verdict.valDelta,
        holdoutDelta: verdict.holdoutDelta,
        complexityDelta: verdict.complexityDelta,
        gate1Passed: gate1.passed
      });
      if (verdict.decision === 'accepted') {
        state.acceptedCount++;
        state.patienceCount = 0;
        state.cyclesSinceSimplification = isSimplification ? 0 : state.cyclesSinceSimplification + 1;
        atomicWriteJson(baselinePath, candidateEval);
      } else {
        state.rejectedCount++;
        state.patienceCount++;
        state.cyclesSinceSimplification = isSimplification ? 0 : state.cyclesSinceSimplification + 1;
      }
      saveConvergenceState(warehouseDir, state);
    }
    if (isJson) {
      console.log(JSON.stringify({ success: verdict.decision === 'accepted', gate1, verdict, recordedExp }, null, 2));
    } else {
      console.log(`Verdict: ${verdict.decision.toUpperCase()} — ${verdict.reason}`);
      console.log(`  valDelta=${verdict.valDelta} | holdoutDelta=${verdict.holdoutDelta} | complexityDelta=${verdict.complexityDelta} | gate1=${gate1.passed ? 'PASS' : 'FAIL'}`);
    }
    process.exit(verdict.decision === 'accepted' ? 0 : 1);
  }

  const corpusRes = indexCorpus({
    warehouseDir,
    allWorkspaces: true,
    analyzeSingleTranscript: learnMod.analyzeSingleTranscript,
    discoverTranscriptCandidates: learnMod.discoverTranscriptCandidates
  });
  const judgments = loadJudgments(warehouseDir);
  const corpusReport = computeCohortReport(corpusRes.entries, corpusRes.telemetryArchiveEvents, judgments);

  if (args.includes('--check-canary')) {
    let targetVersion = getFlagValue(args, '--version');
    if (!targetVersion) {
      try {
        targetVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
      } catch (e) {
        targetVersion = 'unknown';
      }
    }
    const canary = evaluateCanaryHealth({ entries: corpusRes.entries, targetVersion });
    if (isJson) console.log(JSON.stringify(canary, null, 2));
    else console.log(`Canary Health (${targetVersion}): ${canary.verdict.toUpperCase()} (targetN=${canary.targetCount || (canary.targetCI && canary.targetCI.n) || 0}, baseN=${canary.baselineCount || (canary.baselineCI && canary.baselineCI.n) || 0}${canary.delta !== undefined ? `, delta=${canary.delta}` : ''})`);
    process.exit(canary.verdict === 'regression' ? 1 : 0);
  }

  const evalReport = runEvalSubprocess(REPO_ROOT);
  const experiments = loadExperiments(warehouseDir);
  const prevState = loadConvergenceState(warehouseDir);
  const status = evaluateConvergenceStatus({
    state: prevState,
    corpusReport,
    evalReport,
    experiments
  });
  if (status.state.baselineEfficacyScore === null && corpusReport.compositeScore.okfUsed.mean !== null) {
    status.state.baselineEfficacyScore = corpusReport.compositeScore.okfUsed.mean;
    status.state.baselineEfficacyStdDev = corpusReport.compositeScore.okfUsedStdDev;
  }
  saveConvergenceState(warehouseDir, status.state);

  if (args.includes('--propose') || args.includes('--dispatch-antigravity')) {
    if (evalReport) {
      atomicWriteJson(path.join(warehouseDir, 'current-baseline.json'), evalReport);
    }
    const proposal = selectNextHypothesis({
      corpusReport,
      evalReport,
      experiments,
      convergenceStatus: status
    });

    if (args.includes('--dispatch-antigravity')) {
      if (proposal.action === 'stop') {
        const out = { dispatched: false, skipped: true, mode: status.mode, reason: proposal.reason };
        if (isJson) console.log(JSON.stringify(out, null, 2));
        else console.log(`Dispatch skipped (${status.mode}): ${proposal.reason}`);
        return;
      }
      const payload = buildAntigravityDispatchPayload({
        hypothesisBrief: proposal,
        projectId: process.env.ANTIGRAVITY_PROJECT_ID || null,
        model: getFlagValue(args, '--model') || 'pro'
      });
      if (args.includes('--dry-run')) {
        if (isJson) console.log(JSON.stringify({ dispatched: false, dryRun: true, payload, proposal }, null, 2));
        else {
          console.log('Dry-run Antigravity CreateConversation payload:');
          console.log(JSON.stringify(payload, null, 2));
        }
        return;
      }
      const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
      const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
      if (!lsAddr) {
        console.error('ANTIGRAVITY_LS_ADDRESS is not set. Run with --dry-run outside an active Antigravity session.');
        process.exit(1);
      }
      const response = await postCreateConversation(lsAddr, csrf, payload);
      if (isJson) console.log(JSON.stringify({ dispatched: true, response, proposal }, null, 2));
      else console.log(`✓ Dispatched self-improvement conversation: ${(response.conversation && response.conversation.id) || 'created'}`);
      return;
    }

    if (isJson) console.log(JSON.stringify({ status, proposal }, null, 2));
    else {
      console.log(`Convergence Mode: ${status.mode.toUpperCase()} (${status.reason})`);
      if (proposal.action === 'stop') {
        console.log(`Next Action: STOP — ${proposal.reason}`);
      } else {
        console.log(`Next Action: PROPOSE [${proposal.cycleType} / track=${proposal.track}] cluster=${proposal.clusterId}`);
        console.log(`Hypothesis:  ${proposal.hypothesis}`);
      }
    }
    return;
  }

  // Default: --status
  const output = {
    warehouseDir,
    indexedCount: corpusRes.indexedCount,
    cachedCount: corpusRes.cachedCount,
    convergence: {
      mode: status.mode,
      reason: status.reason,
      patienceCount: status.patienceCount,
      maxPatience: status.maxPatience,
      acceptedCount: status.acceptedCount,
      rejectedCount: status.rejectedCount,
      nextCycleType: status.nextCycleType,
      irreducibleFloorStatus: status.irreducibleFloorStatus
    },
    totals: corpusReport.totals,
    cohorts: corpusReport.cohorts,
    topFailureClusters: corpusReport.failureClusters.slice(0, 5),
    eval: evalReport ? {
      complexity: evalReport.complexity,
      train: evalReport.splits.train.regularizedScore,
      val: evalReport.splits.val.regularizedScore,
      holdout: evalReport.splits.holdout.regularizedScore
    } : null
  };
  if (isJson) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }
  console.log('==========================================================');
  console.log('OKF Efficacy & Autonomous Convergence Status');
  console.log('==========================================================');
  console.log(`Mode:            ${status.mode.toUpperCase()} (patience: ${status.patienceCount}/${status.maxPatience}, accepted: ${status.acceptedCount}, rejected: ${status.rejectedCount})`);
  console.log(`Reason:          ${status.reason}`);
  console.log(`Corpus:          ${corpusReport.totals.totalConversations} conversations (${corpusReport.totals.substantiveConversations} substantive | +${corpusRes.indexedCount} indexed, ${corpusRes.cachedCount} cached)`);
  console.log(`Cohorts (OKF):   used=${corpusReport.cohorts.okfUsedVsNotUsed.groupA.efficacyScore.mean} (n=${corpusReport.cohorts.okfUsedVsNotUsed.groupA.count}) vs notUsed=${corpusReport.cohorts.okfUsedVsNotUsed.groupB.efficacyScore.mean} (n=${corpusReport.cohorts.okfUsedVsNotUsed.groupB.count}) | delta=${corpusReport.cohorts.okfUsedVsNotUsed.efficacyScoreDelta}`);
  if (output.eval) {
    console.log(`Golden Eval:     train=${output.eval.train} | val=${output.eval.val} | holdout=${output.eval.holdout} | complexity=${output.eval.complexity.normalizedComplexity}`);
  }
  if (output.topFailureClusters.length > 0) {
    console.log('Top Failure Clusters:');
    for (const c of output.topFailureClusters) {
      console.log(`  - [${c.track}] ${c.id}: freq=${c.frequency}, impact=${c.impactScore} — ${c.label}`);
    }
  }
  console.log('==========================================================');
}

if (require.main === module) {
  main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
  });
}
