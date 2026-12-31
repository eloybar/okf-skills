'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  parseFrontmatter,
  resolveWorkspaceAndBundle: resolveWorkspaceAndBundleCore,
  resolveTelemetryPath,
  recordTelemetry,
  resolveResourceLocalPath,
  isReservedBundleFile
} = require('./okf-core.js');
const { TARGET_STEERING_VERSION, inspectAndSyncSteeringFile } = require('./steering.js');
const { createTelemetryNudge } = require('./telemetry-nudge.js');
const { createGitDrift } = require('./git-drift.js');
const { createFrontier } = require('./frontier.js');
const { createVerifier } = require('./verify.js');
const { createDriftAnalyzer } = require('./drift-analyzer.js');

const STEERING_FILES_TO_CHECK = [
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'GEMINI.md'
];

function createDefaultSyncHelpers() {
  const { checkSessionAnomaliesForNudge } = createTelemetryNudge({ resolveTelemetryPath });
  const {
    isCoModifiedInLatestCommit,
    getEffectiveConceptTime,
    getResourceEffectiveModifiedISO,
    hasConceptSemanticEdit
  } = createGitDrift({ parseFrontmatter, isReservedBundleFile });
  const {
    healStaleHashedAssetBindings,
    scanWorkspaceFiles,
    walkConceptFiles,
    collectBundleMarkdownLower,
    isAcknowledgedInBundle,
    updateIndexFrontier,
    appendLogEntry,
    findUnindexedConcepts,
    updateIndexConcepts
  } = createFrontier({ parseFrontmatter, resolveResourceLocalPath });
  const { updateConceptTimestamp } = createVerifier({
    parseFrontmatter,
    walkConceptFiles,
    appendLogEntry
  });
  const { analyzeConceptDrift, resolveDriftGuardApprovals } = createDriftAnalyzer({
    parseFrontmatter,
    resolveResourceLocalPath,
    isReservedBundleFile,
    getEffectiveConceptTime,
    isCoModifiedInLatestCommit,
    getResourceEffectiveModifiedISO,
    hasConceptSemanticEdit
  });

  return {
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
  };
}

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

function runInProcessLint({ scriptsDir, workspaceRoot, bundleRoot }) {
  let lintPassed = true;
  const siblingLintScript = path.resolve(scriptsDir, '..', '..', 'okf-lint', 'scripts', 'lint.js');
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
  return lintPassed;
}

function printCheckModeReport({
  isJson,
  bundleRoot,
  conceptCount,
  driftedConcepts,
  staleConcepts,
  missingFrontierInIndex,
  unindexedConcepts,
  outdatedSteeringFiles
}) {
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
    console.log(`Concepts checked:    ${conceptCount}`);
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
  return clean ? 0 : 1;
}

function printSyncReport({
  isJson,
  bundleRoot,
  updatedFiles,
  skippedUneditedDrift,
  ackNoDocChange,
  conceptsIndexed,
  unindexedConcepts,
  indexUpdated,
  frontierDelta,
  updatedSteering,
  skippedSteering,
  syncSteering,
  outdatedSteeringFiles,
  logUpdated,
  withViz,
  vizGenerated,
  lintPassed,
  nudgeLine,
  logPath
}) {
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
    return;
  }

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

/**
 * Execute default OKF maintenance audit (`--check`) or sync pipeline.
 * Returns CLI exit code (0 on clean/success, 1 on check drift or missing bundle).
 */
function runMaintainSync({
  args,
  startTime = Date.now(),
  isCheckMode = false,
  isJson = false,
  withViz = false,
  syncSteering = false,
  ackNoDocChange = false,
  ackReason = null,
  scriptsDir = path.resolve(__dirname, '..'),
  resolveWorkspaceAndBundle = defaultResolveWorkspaceAndBundle,
  findBundlesOnOtherBranches = () => [],
  ...providedHelpers
}) {
  const hasAllHelpers =
    providedHelpers.healStaleHashedAssetBindings &&
    providedHelpers.analyzeConceptDrift &&
    providedHelpers.resolveDriftGuardApprovals &&
    providedHelpers.walkConceptFiles &&
    providedHelpers.scanWorkspaceFiles &&
    providedHelpers.collectBundleMarkdownLower &&
    providedHelpers.isAcknowledgedInBundle &&
    providedHelpers.findUnindexedConcepts &&
    providedHelpers.updateIndexConcepts &&
    providedHelpers.updateIndexFrontier &&
    providedHelpers.updateConceptTimestamp &&
    providedHelpers.appendLogEntry &&
    providedHelpers.checkSessionAnomaliesForNudge;

  const helpers = hasAllHelpers
    ? providedHelpers
    : { ...createDefaultSyncHelpers(), ...providedHelpers };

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
    return 1;
  }

  // Auto-sync index.html and skill mirrors when running inside the okf-skills repository
  const repoSyncScript = path.join(workspaceRoot, 'scripts', 'sync-skills.js');
  if (!isCheckMode && fs.existsSync(repoSyncScript) && fs.existsSync(path.join(workspaceRoot, 'index.html'))) {
    try {
      execFileSync(process.execPath, [repoSyncScript], { cwd: workspaceRoot, stdio: 'ignore' });
    } catch (e) {}
  }

  const conceptFiles = helpers.walkConceptFiles(bundleRoot);
  const healedAssetConcepts = !isCheckMode
    ? helpers.healStaleHashedAssetBindings(conceptFiles, workspaceRoot, bundleRoot)
    : [];

  // 1. Analyze concepts for drift and documented resources
  const {
    documentedResources,
    driftedConcepts,
    staleConcepts,
    allConceptRecords,
    recordByAbsKey,
    driftedByAbsKey
  } = helpers.analyzeConceptDrift({
    conceptFiles,
    bundleRoot,
    workspaceRoot,
    healedAssetConcepts
  });

  // 2. Scan workspace for undocumented frontier files
  const frontierList = helpers.scanWorkspaceFiles(workspaceRoot, workspaceRoot, documentedResources, [], null, bundleRoot);

  // Check if index.md has unlisted frontier files or unindexed active concepts
  const indexPath = path.join(bundleRoot, 'index.md');
  const missingFrontierInIndex = [];
  if (fs.existsSync(indexPath)) {
    const bundleMarkdownLower = helpers.collectBundleMarkdownLower(bundleRoot);
    for (const f of frontierList) {
      if (!helpers.isAcknowledgedInBundle(f.path, bundleMarkdownLower)) {
        missingFrontierInIndex.push(f.path);
      }
    }
  }
  const unindexedRecords = helpers.findUnindexedConcepts(indexPath, allConceptRecords);
  const unindexedConcepts = unindexedRecords.map(r => r.file);

  // 3. Inspect steering notice files across all supported agents
  const outdatedSteeringFiles = [];
  for (const sName of STEERING_FILES_TO_CHECK) {
    const sPath = path.join(workspaceRoot, sName);
    const res = inspectAndSyncSteeringFile(sPath, workspaceRoot, bundleRoot, TARGET_STEERING_VERSION, true);
    if (res.outdated) {
      outdatedSteeringFiles.push(sName);
    }
  }

  if (isCheckMode) {
    return printCheckModeReport({
      isJson,
      bundleRoot,
      conceptCount: conceptFiles.length,
      driftedConcepts,
      staleConcepts,
      missingFrontierInIndex,
      unindexedConcepts,
      outdatedSteeringFiles
    });
  }

  // 3. Execution / Sync Mode
  const logEntries = [];
  const maintainParts = [];
  const updatedFiles = [];

  // 3a. Sync steering notice files only when explicitly requested via --sync-steering
  const updatedSteering = [];
  const skippedSteering = [];
  if (syncSteering) {
    for (const sName of STEERING_FILES_TO_CHECK) {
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
  const allowedAbsKeys = helpers.resolveDriftGuardApprovals({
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

    const ok = helpers.updateConceptTimestamp(drift.fullPath, nowISO, actor, syncDate);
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
    conceptsIndexed = helpers.updateIndexConcepts(indexPath, unindexedRecords);
    if (conceptsIndexed) {
      maintainParts.push(`indexed (${unindexedRecords.length}): ${unindexedConcepts.join(', ')}`);
    }
    frontierDelta = helpers.updateIndexFrontier(indexPath, frontierList, documentedResources, workspaceRoot);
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
    logUpdated = helpers.appendLogEntry(logPath, logEntries, dateStr);
  }

  // 3e. Regenerate visualizer only when explicitly requested via --viz
  let vizGenerated = false;
  const siblingVizScript = path.resolve(scriptsDir, '..', '..', 'okf-visualize', 'scripts', 'visualize.js');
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
  const lintPassed = runInProcessLint({ scriptsDir, workspaceRoot, bundleRoot });

  const nudgeLine = helpers.checkSessionAnomaliesForNudge(workspaceRoot, args);
  const durationMs = Date.now() - startTime;
  const anomalies = [];
  if (durationMs > 4000) anomalies.push('slow_exec');
  if (!lintPassed) anomalies.push('lint_error');
  if (skippedUneditedDrift.length > 0) anomalies.push('unedited_drift_blocked');

  printSyncReport({
    isJson,
    bundleRoot,
    updatedFiles,
    skippedUneditedDrift,
    ackNoDocChange,
    conceptsIndexed,
    unindexedConcepts,
    indexUpdated,
    frontierDelta,
    updatedSteering,
    skippedSteering,
    syncSteering,
    outdatedSteeringFiles,
    logUpdated,
    withViz,
    vizGenerated,
    lintPassed,
    nudgeLine,
    logPath
  });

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

  return 0;
}

module.exports = { runMaintainSync };
