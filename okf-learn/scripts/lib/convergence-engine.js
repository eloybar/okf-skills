'use strict';

const fs = require('fs');
const path = require('path');
const { debugLog } = require('./okf-core.js');
const {
  atomicWriteJson,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore
} = require('./corpus-warehouse.js');

const DEFAULT_CONVERGENCE_CONFIG = {
  minEpsilon: 0.5,
  maxPatience: 5,
  holdoutAuditInterval: 3,
  simplificationInterval: 4,
  driftWindowSize: 20,
  driftSigmaThreshold: 2.0,
  irreducibleFloor: {
    minValEvalScore: 98.5,
    maxUnresolvedFileMisses: 0,
    maxTruncations: 0,
    maxP95LatencyMs: 50,
    maxHurtJudgeRate: 0,
    maxAbsentNeededRate: 0
  }
};

function getConvergenceStatePath(warehouseDir) {
  return path.join(warehouseDir, 'convergence-state.json');
}

function getExperimentsPath(warehouseDir) {
  return path.join(warehouseDir, 'experiments.jsonl');
}

function createInitialState() {
  return {
    schemaVersion: 1,
    mode: 'active',
    patienceCount: 0,
    cyclesSinceSimplification: 0,
    acceptedCount: 0,
    rejectedCount: 0,
    baselineEfficacyScore: null,
    baselineEfficacyStdDev: 0,
    baselineHoldoutEvalScore: null,
    lastReason: 'Initial active optimization state.',
    lastTransitionAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function loadConvergenceState(warehouseDir) {
  const sPath = getConvergenceStatePath(warehouseDir);
  if (!fs.existsSync(sPath)) return createInitialState();
  try {
    const parsed = JSON.parse(fs.readFileSync(sPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return { ...createInitialState(), ...parsed };
    }
  } catch (e) {
    debugLog('loadConvergenceState', e);
  }
  return createInitialState();
}

function saveConvergenceState(warehouseDir, state) {
  const sPath = getConvergenceStatePath(warehouseDir);
  const payload = {
    ...state,
    updatedAt: new Date().toISOString()
  };
  atomicWriteJson(sPath, payload);
  return payload;
}

function loadExperiments(warehouseDir) {
  const ePath = getExperimentsPath(warehouseDir);
  const list = [];
  if (!fs.existsSync(ePath)) return list;
  try {
    const raw = fs.readFileSync(ePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        list.push(JSON.parse(line));
      } catch (e) {
        debugLog('loadExperiments-line', e);
      }
    }
  } catch (e) {
    debugLog('loadExperiments', e);
  }
  return list;
}

function recordExperiment(warehouseDir, experiment) {
  if (!fs.existsSync(warehouseDir)) {
    fs.mkdirSync(warehouseDir, { recursive: true });
  }
  const entry = {
    timestamp: new Date().toISOString(),
    id: experiment.id || `exp-${Date.now()}`,
    clusterId: experiment.clusterId || 'manual',
    hypothesis: String(experiment.hypothesis || ''),
    cycleType: experiment.cycleType || 'optimization',
    decision: experiment.decision,
    reason: String(experiment.reason || ''),
    valDelta: Number.isFinite(experiment.valDelta) ? experiment.valDelta : null,
    holdoutDelta: Number.isFinite(experiment.holdoutDelta) ? experiment.holdoutDelta : null,
    complexityDelta: Number.isFinite(experiment.complexityDelta) ? experiment.complexityDelta : null,
    gate1Passed: Boolean(experiment.gate1Passed)
  };
  fs.appendFileSync(getExperimentsPath(warehouseDir), JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}

function checkIrreducibleFloor(corpusReport, evalReport, floorConfig) {
  const floor = { ...DEFAULT_CONVERGENCE_CONFIG.irreducibleFloor, ...(floorConfig || {}) };
  const clusters = (corpusReport && Array.isArray(corpusReport.failureClusters)) ? corpusReport.failureClusters : [];
  const fileMissCluster = clusters.find(c => c.id === 'file-miss');
  const truncCluster = clusters.find(c => c.id === 'query-truncation');
  const unresolvedFileMisses = fileMissCluster ? fileMissCluster.frequency : 0;
  const truncations = truncCluster ? truncCluster.frequency : 0;
  const p95LatencyMs = (corpusReport && corpusReport.totals) ? corpusReport.totals.p95TelemetryLatencyMs : null;
  const valRawScore = (evalReport && evalReport.splits && evalReport.splits.val)
    ? evalReport.splits.val.rawCompositeScore
    : null;
  const judge = (corpusReport && corpusReport.judgeSummary) ? corpusReport.judgeSummary : {};

  const checks = {
    valEvalOk: valRawScore === null ? false : valRawScore >= floor.minValEvalScore,
    fileMissesOk: unresolvedFileMisses <= floor.maxUnresolvedFileMisses,
    truncationsOk: truncations <= floor.maxTruncations,
    latencyOk: p95LatencyMs === null ? true : p95LatencyMs <= floor.maxP95LatencyMs,
    hurtJudgeOk: judge.hurtRate === null || judge.hurtRate === undefined ? true : judge.hurtRate <= floor.maxHurtJudgeRate,
    absentNeededOk: judge.absentNeededRate === null || judge.absentNeededRate === undefined ? true : judge.absentNeededRate <= floor.maxAbsentNeededRate
  };
  const allMet = Object.values(checks).every(Boolean);
  return {
    allMet,
    checks,
    observed: {
      valRawScore,
      unresolvedFileMisses,
      truncations,
      p95LatencyMs,
      hurtRate: judge.hurtRate !== undefined ? judge.hurtRate : null,
      absentNeededRate: judge.absentNeededRate !== undefined ? judge.absentNeededRate : null
    }
  };
}

function evaluateConvergenceStatus({ state, corpusReport, evalReport, experiments = [], config = {} }) {
  const cfg = {
    ...DEFAULT_CONVERGENCE_CONFIG,
    ...config,
    irreducibleFloor: { ...DEFAULT_CONVERGENCE_CONFIG.irreducibleFloor, ...(config.irreducibleFloor || {}) }
  };
  const nextState = { ...(state || createInitialState()) };
  const floorStatus = checkIrreducibleFloor(corpusReport, evalReport, cfg.irreducibleFloor);

  const rolling = (corpusReport && corpusReport.compositeScore && corpusReport.compositeScore.rollingLast20Okf)
    ? corpusReport.compositeScore.rollingLast20Okf
    : { count: 0, mean: null };
  const okfStd = (corpusReport && corpusReport.compositeScore)
    ? Number(corpusReport.compositeScore.okfUsedStdDev || 0)
    : 0;

  const holdoutRawScore = (
    evalReport &&
    evalReport.splits &&
    evalReport.splits.holdout &&
    Number.isFinite(evalReport.splits.holdout.rawCompositeScore)
  ) ? evalReport.splits.holdout.rawCompositeScore : null;

  let mode = nextState.mode || 'active';
  let reason = nextState.lastReason || 'Active optimization loop.';
  let wakeupReason = null;

  if (mode === 'active') {
    if (floorStatus.allMet) {
      mode = 'dormant';
      reason = 'Irreducible floor reached across eval score, file misses, truncations, latency, and judge rates.';
      if (holdoutRawScore !== null) nextState.baselineHoldoutEvalScore = holdoutRawScore;
    } else if (nextState.patienceCount >= cfg.maxPatience) {
      mode = 'dormant';
      reason = `Plateau detected: ${nextState.patienceCount} consecutive non-accepted hypothesis cycles (maxPatience=${cfg.maxPatience}).`;
      if (holdoutRawScore !== null) nextState.baselineHoldoutEvalScore = holdoutRawScore;
    }
  } else if (mode === 'dormant') {
    const dropThreshold = Math.max(cfg.driftSigmaThreshold * (nextState.baselineEfficacyStdDev || okfStd || 0), 5.0);
    if (
      nextState.baselineEfficacyScore !== null &&
      rolling.count >= 5 &&
      rolling.mean !== null &&
      (nextState.baselineEfficacyScore - rolling.mean) > dropThreshold
    ) {
      mode = 'active';
      wakeupReason = `Rolling window efficacy dropped from ${nextState.baselineEfficacyScore} to ${rolling.mean} (threshold ${dropThreshold.toFixed(1)}).`;
      reason = wakeupReason;
      nextState.patienceCount = 0;
    } else if (corpusReport && corpusReport.totals && corpusReport.totals.unrecognizedCount > 0) {
      mode = 'active';
      wakeupReason = `Detected ${corpusReport.totals.unrecognizedCount} unrecognized transcript format(s).`;
      reason = wakeupReason;
      nextState.patienceCount = 0;
    } else if (
      nextState.baselineHoldoutEvalScore !== null &&
      holdoutRawScore !== null &&
      (nextState.baselineHoldoutEvalScore - holdoutRawScore) > 2.0
    ) {
      mode = 'active';
      wakeupReason = `Holdout eval score dropped from ${nextState.baselineHoldoutEvalScore} to ${holdoutRawScore}.`;
      reason = wakeupReason;
      nextState.patienceCount = 0;
    } else if (nextState.baselineHoldoutEvalScore === null && holdoutRawScore !== null) {
      nextState.baselineHoldoutEvalScore = holdoutRawScore;
    }
  }

  const nextCycleType = mode === 'dormant'
    ? 'none'
    : (nextState.cyclesSinceSimplification >= cfg.simplificationInterval - 1 ? 'simplification' : 'optimization');

  if (mode !== nextState.mode) {
    nextState.mode = mode;
    nextState.lastReason = reason;
    nextState.lastTransitionAt = new Date().toISOString();
  }

  return {
    mode,
    reason,
    wakeupReason,
    patienceCount: nextState.patienceCount,
    maxPatience: cfg.maxPatience,
    acceptedCount: nextState.acceptedCount,
    rejectedCount: nextState.rejectedCount,
    totalExperiments: experiments.length,
    nextCycleType,
    rollingWindow: rolling,
    irreducibleFloorStatus: floorStatus,
    state: nextState
  };
}

function selectNextHypothesis({ corpusReport, evalReport, experiments = [], convergenceStatus, config = {} }) {
  const cfg = { ...DEFAULT_CONVERGENCE_CONFIG, ...config };
  if (convergenceStatus && convergenceStatus.mode === 'dormant') {
    return { action: 'stop', reason: convergenceStatus.reason };
  }

  if (convergenceStatus && convergenceStatus.nextCycleType === 'simplification') {
    const comp = evalReport && evalReport.complexity ? evalReport.complexity : null;
    return {
      action: 'propose',
      cycleType: 'simplification',
      track: 'skill',
      clusterId: 'occam-simplification',
      hypothesis: 'Prune redundant SKILL.md prose or overlapping heuristic branches to reduce normalizedComplexity while maintaining val rawCompositeScore.',
      metrics: comp
    };
  }

  const recentWindow = experiments.slice(-cfg.maxPatience);
  const recentlyRejected = new Set(
    recentWindow.filter(e => e.decision !== 'accepted' && e.clusterId).map(e => e.clusterId)
  );

  const clusters = (corpusReport && Array.isArray(corpusReport.failureClusters)) ? corpusReport.failureClusters : [];
  const candidate = clusters.find(c => !recentlyRejected.has(c.id));
  if (candidate) {
    return {
      action: 'propose',
      cycleType: 'optimization',
      track: candidate.track,
      clusterId: candidate.id,
      category: candidate.category,
      impactScore: candidate.impactScore,
      frequency: candidate.frequency,
      hypothesis: `Remediate top failure cluster '${candidate.id}' (${candidate.label}) across ${candidate.frequency} occurrence(s).`,
      examples: candidate.examples
    };
  }

  // Fallback to train-split eval failures if any remain
  const trainEval = evalReport && evalReport.splits && evalReport.splits.train ? evalReport.splits.train : null;
  if (trainEval) {
    const rFails = (trainEval.retrieval && trainEval.retrieval.failures) || [];
    const cFails = (trainEval.classifier && trainEval.classifier.failures) || [];
    if (rFails.length > 0 && !recentlyRejected.has('eval-train-retrieval')) {
      return {
        action: 'propose',
        cycleType: 'optimization',
        track: 'skill',
        clusterId: 'eval-train-retrieval',
        hypothesis: `Fix ${rFails.length} train-split retrieval failure(s) in okf-query (${rFails.map(f => f.query).slice(0, 3).join(', ')}).`,
        examples: rFails.slice(0, 3)
      };
    }
    if (cFails.length > 0 && !recentlyRejected.has('eval-train-classifier')) {
      return {
        action: 'propose',
        cycleType: 'optimization',
        track: 'skill',
        clusterId: 'eval-train-classifier',
        hypothesis: `Fix ${cFails.length} train-split classifier failure(s) in okf-learn (${cFails.map(f => f.id).slice(0, 3).join(', ')}).`,
        examples: cFails.slice(0, 3)
      };
    }
  }

  return {
    action: 'stop',
    reason: 'No untried failure clusters or train-split eval failures remain.'
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function evaluateCandidateVerdict({ baselineEval, candidateEval, gate1Passed, isSimplification = false, acceptedSoFar = 0, config = {} }) {
  const cfg = { ...DEFAULT_CONVERGENCE_CONFIG, ...config };
  const valBase = baselineEval.splits.val;
  const valCand = candidateEval.splits.val;
  const holdBase = baselineEval.splits.holdout;
  const holdCand = candidateEval.splits.holdout;

  const valDelta = round2(valCand.regularizedScore - valBase.regularizedScore);
  const holdoutDelta = round2(holdCand.regularizedScore - holdBase.regularizedScore);
  const complexityDelta = Math.round(
    (candidateEval.complexity.normalizedComplexity - baselineEval.complexity.normalizedComplexity) * 1000
  ) / 1000;

  if (!gate1Passed) {
    return {
      decision: 'rejected',
      reason: 'gate1_failed: tests, sync-skills, check-js, or okf-lint --drift failed.',
      valDelta,
      holdoutDelta,
      complexityDelta
    };
  }

  // Guard against sub-metric regression on validation split
  const retDelta = round2(valCand.retrieval.retrievalScore - valBase.retrieval.retrievalScore);
  const clsDelta = round2(valCand.classifier.classifierScore - valBase.classifier.classifierScore);
  if (retDelta < -0.5 || clsDelta < -0.5) {
    return {
      decision: 'rejected',
      reason: `val_submetric_regression: retrievalDelta=${retDelta}, classifierDelta=${clsDelta}.`,
      valDelta,
      holdoutDelta,
      complexityDelta
    };
  }

  if (isSimplification) {
    const rawDelta = round2(valCand.rawCompositeScore - valBase.rawCompositeScore);
    if (complexityDelta < 0 && rawDelta >= -0.1) {
      // Check holdout on periodic audit
      if ((acceptedSoFar + 1) % cfg.holdoutAuditInterval === 0 && holdoutDelta < -0.5) {
        return {
          decision: 'rejected',
          reason: `overfitting_holdout_regression: holdoutDelta=${holdoutDelta} on periodic holdout audit.`,
          valDelta,
          holdoutDelta,
          complexityDelta
        };
      }
      return {
        decision: 'accepted',
        reason: `simplification_accepted: complexityDelta=${complexityDelta}, rawValDelta=${rawDelta}.`,
        valDelta,
        holdoutDelta,
        complexityDelta
      };
    }
    return {
      decision: 'rejected',
      reason: `simplification_insufficient: complexityDelta=${complexityDelta}, rawValDelta=${rawDelta}.`,
      valDelta,
      holdoutDelta,
      complexityDelta
    };
  }

  if (valDelta < cfg.minEpsilon) {
    return {
      decision: 'rejected',
      reason: `below_min_epsilon: valDelta=${valDelta} < minEpsilon=${cfg.minEpsilon}.`,
      valDelta,
      holdoutDelta,
      complexityDelta
    };
  }

  if ((acceptedSoFar + 1) % cfg.holdoutAuditInterval === 0 && holdoutDelta < -0.5) {
    return {
      decision: 'rejected',
      reason: `overfitting_holdout_regression: holdoutDelta=${holdoutDelta} on periodic holdout audit.`,
      valDelta,
      holdoutDelta,
      complexityDelta
    };
  }

  return {
    decision: 'accepted',
    reason: `accepted: valDelta=${valDelta} >= minEpsilon=${cfg.minEpsilon}, complexityDelta=${complexityDelta}.`,
    valDelta,
    holdoutDelta,
    complexityDelta
  };
}

function evaluateCanaryHealth({ entries = [], targetVersion, baselineVersion = null, minSamples = 5 }) {
  const substantive = entries.filter(e => e && e.isSubstantive);
  const withVersion = substantive.filter(e => e.telemetryJoined && Array.isArray(e.telemetryJoined.okfVersions) && e.telemetryJoined.okfVersions.length > 0);
  const targetGroup = withVersion.filter(e => e.telemetryJoined.okfVersions.includes(targetVersion));
  const baselineGroup = baselineVersion
    ? withVersion.filter(e => e.telemetryJoined.okfVersions.includes(baselineVersion))
    : withVersion.filter(e => !e.telemetryJoined.okfVersions.includes(targetVersion));

  if (targetGroup.length < minSamples || baselineGroup.length < minSamples) {
    return {
      verdict: 'insufficient_data',
      targetVersion,
      baselineVersion: baselineVersion || 'prior',
      targetCount: targetGroup.length,
      baselineCount: baselineGroup.length,
      minSamples
    };
  }

  const targetScores = targetGroup.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));
  const baseScores = baselineGroup.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));
  const targetCI = bootstrapMeanCI(targetScores);
  const baseCI = bootstrapMeanCI(baseScores);
  const test = mannWhitneyU(targetScores, baseScores);
  const delta = round2(targetCI.mean - baseCI.mean);

  const isRegression = delta < -3.0 && test.significant95;
  return {
    verdict: isRegression ? 'regression' : 'healthy',
    targetVersion,
    baselineVersion: baselineVersion || 'prior',
    targetCI,
    baselineCI: baseCI,
    delta,
    significance: test
  };
}

function buildAntigravityDispatchPayload({ hypothesisBrief, projectId = null, model = 'pro' }) {
  const payload = {
    title: `OKF Self-Improve: ${hypothesisBrief.clusterId || 'cycle'}`,
    model,
    tags: ['okf-self-improve', 'automation'],
    prompt: [
      {
        text:
          `Execute one bounded OKF self-improvement cycle in this repository.\n\n` +
          `Hypothesis (${hypothesisBrief.cycleType} / track=${hypothesisBrief.track}):\n` +
          `${hypothesisBrief.hypothesis}\n\n` +
          `Steps:\n` +
          `1. Create a branch off main and implement the smallest targeted fix.\n` +
          `2. Run: node okf-learn/scripts/self-improve.js --verify-candidate --hypothesis "${hypothesisBrief.hypothesis.replace(/"/g, "'")}" --cluster "${hypothesisBrief.clusterId}"${hypothesisBrief.cycleType === 'simplification' ? ' --simplification' : ''} --record\n` +
          `3. If accepted (exit 0), update OKF docs if contracts changed, run okf-maintain & okf-lint --drift, and open a PR.\n` +
          `4. If rejected (exit 1), revert code edits and stop.`
      }
    ]
  };
  if (projectId) payload.projectId = projectId;
  return payload;
}

module.exports = {
  DEFAULT_CONVERGENCE_CONFIG,
  getConvergenceStatePath,
  getExperimentsPath,
  createInitialState,
  loadConvergenceState,
  saveConvergenceState,
  loadExperiments,
  recordExperiment,
  checkIrreducibleFloor,
  evaluateConvergenceStatus,
  selectNextHypothesis,
  evaluateCandidateVerdict,
  evaluateCanaryHealth,
  buildAntigravityDispatchPayload
};
