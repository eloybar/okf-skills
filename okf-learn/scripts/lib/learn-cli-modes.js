const path = require('path');

const {
  indexCorpus,
  computeCohortReport,
  assignDatasetSplits
} = require('./corpus-warehouse.js');
const {
  loadJudgments,
  buildStratifiedJudgeQueue,
  runExternalJudge
} = require('./judge-pipeline.js');
const {
  loadConvergenceState,
  loadExperiments,
  evaluateConvergenceStatus
} = require('./convergence-engine.js');
const { mineEvalCandidates } = require('./eval-miner.js');

function getOptVal(args, flag) {
  const idx = args.indexOf(flag);
  return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
}

function runCorpusModes({
  args,
  isJson,
  telPath,
  warehouseDir,
  analyzeSingleTranscript,
  discoverTranscriptCandidates
}) {
  if (
    !args.includes('--index-corpus') &&
    !args.includes('--corpus') &&
    !args.includes('--judge-queue') &&
    !args.includes('--mine-eval')
  ) {
    return false;
  }

  const quiet = args.includes('--quiet');
  const brainArg = getOptVal(args, '--brain-dir');
  const wsArg = getOptVal(args, '--workspace');
  const corpusRes = indexCorpus({
    warehouseDir,
    brainDir: brainArg ? path.resolve(brainArg) : undefined,
    telemetryPath: telPath,
    workspaceFilter: wsArg ? path.resolve(wsArg) : undefined,
    allWorkspaces: args.includes('--all-workspaces') || !wsArg,
    forceReindex: args.includes('--force-reindex'),
    analyzeSingleTranscript,
    discoverTranscriptCandidates
  });

  if (args.includes('--index-corpus')) {
    if (!quiet) {
      if (isJson) {
        console.log(JSON.stringify({
          success: true,
          warehouseDir: corpusRes.warehouseDir,
          indexPath: corpusRes.indexPath,
          indexedCount: corpusRes.indexedCount,
          cachedCount: corpusRes.cachedCount,
          totalEntries: corpusRes.totalEntries
        }, null, 2));
      } else {
        console.log(`✓ Corpus indexed: ${corpusRes.totalEntries} conversations (+${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached) -> ${corpusRes.indexPath}`);
      }
    }
    return true;
  }

  if (args.includes('--mine-eval')) {
    assignDatasetSplits(corpusRes.entries);
    const outArg = getOptVal(args, '--out');
    const outPath = outArg
      ? path.resolve(outArg)
      : path.join(warehouseDir, 'mined-eval-candidates.json');
    const mined = mineEvalCandidates({ entries: corpusRes.entries, outPath });
    if (isJson) console.log(JSON.stringify({ success: true, outPath, mined }, null, 2));
    else console.log(`✓ Mined ${mined.retrievalCandidates.length} retrieval and ${mined.correctionCandidates.length} correction candidates -> ${outPath}`);
    return true;
  }

  const judgments = loadJudgments(warehouseDir);
  if (args.includes('--judge-queue')) {
    const limitVal = parseInt(getOptVal(args, '--limit') || '10', 10) || 10;
    const queue = buildStratifiedJudgeQueue({ entries: corpusRes.entries, judgments, limit: limitVal });
    const judgeCmd = getOptVal(args, '--judge-cmd');
    if (judgeCmd) {
      const execRes = runExternalJudge({ packets: queue.packets, judgeCmd, warehouseDir });
      if (isJson) console.log(JSON.stringify({ success: execRes.errors.length === 0, queue, ...execRes }, null, 2));
      else console.log(`✓ External judge completed: ${execRes.recorded.length} recorded, ${execRes.errors.length} error(s).`);
      return true;
    }
    if (isJson) console.log(JSON.stringify({ success: true, ...queue }, null, 2));
    else {
      console.log(`Stratified Judge Queue: ${queue.packets.length} packet(s) (${queue.totalUnjudged} unjudged substantive sessions)`);
      for (const p of queue.packets) {
        console.log(`  - [${p.stratum}] ${p.conversationId} | score=${p.efficacyScore} | usedOkf=${p.efficacy.usedOkf} | misses=${p.friction.queryMisses.length}`);
      }
    }
    return true;
  }

  // --corpus full cohort efficacy report
  const cohortReport = computeCohortReport(corpusRes.entries, corpusRes.telemetryArchiveEvents, judgments);
  const convergence = evaluateConvergenceStatus({
    state: loadConvergenceState(warehouseDir),
    corpusReport: cohortReport,
    evalReport: null,
    experiments: loadExperiments(warehouseDir)
  });
  if (isJson) {
    console.log(JSON.stringify({
      success: true,
      warehouseDir: corpusRes.warehouseDir,
      indexedCount: corpusRes.indexedCount,
      cachedCount: corpusRes.cachedCount,
      cohortReport,
      convergence: {
        mode: convergence.mode,
        reason: convergence.reason,
        patienceCount: convergence.patienceCount,
        maxPatience: convergence.maxPatience
      }
    }, null, 2));
    return true;
  }
  const uvn = cohortReport.cohorts.okfUsedVsNotUsed;
  const wOkf = cohortReport.cohorts.withinOkfWorkspaces;
  console.log('==========================================================');
  console.log('OKF System-Wide Corpus Efficacy Report');
  console.log('==========================================================');
  console.log(`Corpus:          ${cohortReport.totals.totalConversations} conversations (${cohortReport.totals.substantiveConversations} substantive | +${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached)`);
  console.log(`Workspaces:      ${cohortReport.totals.workspaceCount} total (${cohortReport.totals.okfEnabledWorkspaces} OKF-enabled) | Telemetry archive: ${cohortReport.totals.telemetryArchiveEvents} events`);
  console.log(`Splits:          train=${cohortReport.totals.splits.train} | val=${cohortReport.totals.splits.val} | holdout=${cohortReport.totals.splits.holdout}`);
  console.log(`Convergence:     ${convergence.mode.toUpperCase()} (patience ${convergence.patienceCount}/${convergence.maxPatience})`);
  console.log('----------------------------------------------------------');
  console.log(`OKF Used vs Not: used=${uvn.groupA.efficacyScore.mean} (n=${uvn.groupA.count}) | notUsed=${uvn.groupB.efficacyScore.mean} (n=${uvn.groupB.count}) | delta=${uvn.efficacyScoreDelta}`);
  console.log(`In OKF Repos:    grounded=${wOkf.groupA.efficacyScore.mean} (n=${wOkf.groupA.count}) | skipped=${wOkf.groupB.efficacyScore.mean} (n=${wOkf.groupB.count}) | delta=${wOkf.efficacyScoreDelta}`);
  if (cohortReport.conceptUtility.length > 0) {
    console.log(`Concept Utility: ${cohortReport.conceptUtility.length} tracked (oversized: ${cohortReport.conceptUtility.filter(c => c.flag === 'oversized').length}, low-utility: ${cohortReport.conceptUtility.filter(c => c.flag === 'low-utility').length})`);
  }
  if (cohortReport.failureClusters.length > 0) {
    console.log('Top Failure Clusters:');
    for (const fc of cohortReport.failureClusters.slice(0, 5)) {
      console.log(`  - [${fc.track}] ${fc.id}: freq=${fc.frequency}, impact=${fc.impactScore} — ${fc.label}`);
    }
  }
  console.log('==========================================================');
  return true;
}

function printAuditReport(report) {
  const c = report.conversation;
  const t = report.telemetry;
  const ls = report.learningSignals;
  console.log('==========================================================');
  console.log(`OKF Skill Self-Improvement Report${c.conversationId ? ` (Conversation: ${c.conversationId})` : ''}`);
  console.log('==========================================================');
  if (c.warning) {
    console.log(`⚠️  Warning:          ${c.warning}`);
  }
  if (c.found && c.transcriptFormat !== 'unrecognized' && c.transcriptFormat !== 'empty') {
    console.log(`Session Metrics:     ${c.stepCount} steps | ${c.userTurnCount} user turns | ${c.durationMinutes} min${c.transcriptFormat ? ` | Format: ${c.transcriptFormat}` : ''}${c.inferredWorkspace ? ` | Workspace: ${c.inferredWorkspace}` : ''}`);
    console.log(`Gate Compliance:     ${c.gateCompliance.scorePercent}%`);
    console.log(`  - Session-start lint --drift:   ${c.gateCompliance.sessionStartLint ? 'PASS' : 'MISS'}`);
    console.log(`  - Pre-work okf-query calls:     ${c.gateCompliance.preWorkQueries > 0 ? `PASS (${c.gateCompliance.preWorkQueries} calls)` : 'MISS'}`);
    console.log(`  - OKF Check citations:          ${c.gateCompliance.conceptCitations > 0 ? `PASS (${c.gateCompliance.conceptCitations} turns)` : 'MISS'}`);
    console.log(`  - Pre-completion okf-maintain:  ${c.gateCompliance.preCompletionMaintain ? 'PASS' : (c.gateCompliance.manualMaintainInvoked ? 'MISS (manual user /okf-maintain rescue)' : 'MISS')}`);
    console.log('----------------------------------------------------------');
    console.log('Transcript Friction:');
    console.log(`  - Query misses:                 ${c.friction.queryMisses.length}${c.friction.queryMisses.length ? ` (${c.friction.queryMisses.map(m => m.missedTarget).join(', ')})` : ''}`);
    console.log(`  - Context bloat (>40KB):        ${c.friction.contextBloat.length}${c.friction.contextBloat.length ? ` (${c.friction.contextBloat.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
    console.log(`  - Truncated queries (>9.5KB):   ${c.friction.truncatedQueries.length}${c.friction.truncatedQueries.length ? ` (${c.friction.truncatedQueries.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
    console.log(`  - Backgrounded slow commands:   ${c.friction.slowCommands.length}`);
    let stopGateDetail = '';
    if (c.friction.stopGateBlocks.length > 0) {
      const sgCounts = {};
      for (const b of c.friction.stopGateBlocks) {
        const k = b.kind || 'other';
        sgCounts[k] = (sgCounts[k] || 0) + 1;
      }
      stopGateDetail = ` (${Object.entries(sgCounts).map(([k, v]) => `${v} ${k}`).join(', ')})`;
    }
    console.log(`  - Stop Gate blocks:             ${c.friction.stopGateBlocks.length}${stopGateDetail}`);
    console.log(`  - Tool errors:                  ${c.friction.toolErrors.total} (edit_file target-not-found: ${c.friction.toolErrors.editFileTargetNotFound})`);
    console.log('----------------------------------------------------------');
    console.log('Qualitative Learning Signals:');
    console.log(`  - User corrections detected:    ${ls.userCorrections.length}`);
    console.log(`  - Oversized concepts (>12KB):   ${ls.oversizedConcepts.length}${ls.oversizedConcepts.length ? ` (${ls.oversizedConcepts.map(o => o.file).join(', ')})` : ''}`);
  } else {
    console.log('Transcript:          No matching conversation transcript found.');
  }
  if (report.recentSessions && report.recentSessions.length > 0) {
    console.log('----------------------------------------------------------');
    console.log(`Recent Substantive Sessions (${report.recentSessions.length}):`);
    for (const rs of report.recentSessions) {
      const extraSignals = (rs.stopGateBlocks > 0 || rs.userCorrections > 0)
        ? ` | stop-gate: ${rs.stopGateBlocks} | corrections: ${rs.userCorrections}`
        : '';
      console.log(`  - ${rs.conversationId} | ${rs.stepCount} steps | gates: ${rs.scorePercent}% | misses: ${rs.queryMisses} | bloat: ${rs.contextBloat} | errors: ${rs.toolErrors}${extraSignals}${rs.inferredWorkspace ? ` | ${rs.inferredWorkspace}` : ''}`);
    }
  }
  if (report.skillLearningsQueue && report.skillLearningsQueue.length > 0) {
    console.log('----------------------------------------------------------');
    console.log(`Queued Cross-Repo Skill Learnings (${report.skillLearningsQueue.length}):`);
    for (const qn of report.skillLearningsQueue) {
      console.log(`  - [${qn.skill}/${qn.category}] ${qn.message} (from ${qn.workspaceRoot})`);
    }
  }
  console.log('----------------------------------------------------------');
  console.log(`Passive Telemetry:   ${t.totalEvents} CLI events recorded`);
  console.log(`  - Query misses:                 ${t.queryMisses.length} | Fallbacks used: ${t.fallbacksUsed.length}`);
  console.log(`  - Context bloats (>40KB):       ${t.contextBloats.length} | Slow runs: ${t.slowRuns.length} | Drift guard blocks: ${t.driftGuardBlocks.length}`);
  console.log('----------------------------------------------------------');
  console.log('Actionable Recommendations:');
  for (let i = 0; i < report.recommendations.length; i++) {
    const r = report.recommendations[i];
    console.log(`  ${i + 1}. [${r.priority}] (${r.category}) ${r.message}`);
  }
  console.log('==========================================================');
}

module.exports = {
  runCorpusModes,
  printAuditReport
};
