'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { debugLog } = require('./okf-core.js');

const WAREHOUSE_ANALYZER_VERSION = '1.0.5';

function resolveWarehouseDir(args = []) {
  const idx = args.indexOf('--warehouse');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_WAREHOUSE_DIR) return path.resolve(process.env.OKF_WAREHOUSE_DIR);
  return path.join(os.homedir(), '.okf', 'warehouse');
}

function getCorpusIndexPath(warehouseDir) {
  return path.join(warehouseDir, 'corpus-index.json');
}

function getTelemetryArchivePath(warehouseDir, telPathOverride = null) {
  if (process.env.OKF_TELEMETRY_ARCHIVE_PATH) {
    return path.resolve(process.env.OKF_TELEMETRY_ARCHIVE_PATH);
  }
  const direct = path.join(warehouseDir, 'telemetry-archive.jsonl');
  if (fs.existsSync(direct)) return direct;
  if (telPathOverride) {
    const alt = path.join(path.dirname(path.resolve(telPathOverride)), 'warehouse', 'telemetry-archive.jsonl');
    if (fs.existsSync(alt)) return alt;
  }
  return direct;
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const serialized = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (e) {
    debugLog('atomicWriteJson', e);
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (cleanupErr) {}
    fs.writeFileSync(filePath, serialized, 'utf8');
  }
}

function loadCorpusIndex(warehouseDir) {
  const indexPath = getCorpusIndexPath(warehouseDir);
  if (!fs.existsSync(indexPath)) {
    return {
      schemaVersion: 1,
      analyzerVersion: WAREHOUSE_ANALYZER_VERSION,
      updatedAt: null,
      entries: {}
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
      return parsed;
    }
  } catch (e) {
    debugLog('loadCorpusIndex', e);
  }
  return {
    schemaVersion: 1,
    analyzerVersion: WAREHOUSE_ANALYZER_VERSION,
    updatedAt: null,
    entries: {}
  };
}

function saveCorpusIndex(warehouseDir, indexObj) {
  const indexPath = getCorpusIndexPath(warehouseDir);
  const payload = {
    schemaVersion: 1,
    analyzerVersion: WAREHOUSE_ANALYZER_VERSION,
    updatedAt: new Date().toISOString(),
    entries: indexObj.entries || {}
  };
  atomicWriteJson(indexPath, payload);
  return indexPath;
}

function loadTelemetryArchive(archivePath) {
  const events = [];
  const byConversationId = new Map();
  if (!archivePath || !fs.existsSync(archivePath)) {
    return { events, byConversationId };
  }
  try {
    const raw = fs.readFileSync(archivePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (e) {
        debugLog('loadTelemetryArchive-line', e);
        continue;
      }
      if (!ev || typeof ev !== 'object') continue;
      events.push(ev);
      if (ev.conversationId) {
        const cid = String(ev.conversationId);
        if (!byConversationId.has(cid)) {
          byConversationId.set(cid, []);
        }
        byConversationId.get(cid).push(ev);
      }
    }
  } catch (e) {
    debugLog('loadTelemetryArchive', e);
  }
  return { events, byConversationId };
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function mean(arr) {
  const vals = arr.filter(Number.isFinite);
  if (vals.length === 0) return null;
  let sum = 0;
  for (const v of vals) sum += v;
  return sum / vals.length;
}

function median(arr) {
  const vals = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (vals.length === 0) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

function percentile(arr, p) {
  const vals = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (vals.length === 0) return null;
  if (vals.length === 1) return vals[0];
  const idx = clamp01(p / 100) * (vals.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return vals[lo];
  return vals[lo] + (vals[hi] - vals[lo]) * (idx - lo);
}

function stdDev(arr) {
  const vals = arr.filter(Number.isFinite);
  if (vals.length < 2) return 0;
  const m = mean(vals);
  let sumSq = 0;
  for (const v of vals) {
    const d = v - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (vals.length - 1));
}

function createSeededRng(seed = 42) {
  let state = seed >>> 0;
  return function next() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function bootstrapMeanCI(values, options = {}) {
  const vals = values.filter(Number.isFinite);
  const n = vals.length;
  if (n === 0) return { mean: null, low95: null, high95: null, n: 0 };
  const sampleMean = mean(vals);
  if (n === 1) {
    const r = round3(sampleMean);
    return { mean: r, low95: r, high95: r, n: 1 };
  }
  const iterations = options.iterations || 400;
  const rng = createSeededRng(options.seed !== undefined ? options.seed : 42);
  const bootMeans = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) {
      sum += vals[Math.floor(rng() * n)];
    }
    bootMeans.push(sum / n);
  }
  bootMeans.sort((a, b) => a - b);
  return {
    mean: round3(sampleMean),
    low95: round3(percentile(bootMeans, 2.5)),
    high95: round3(percentile(bootMeans, 97.5)),
    n
  };
}

function erfcApprox(x) {
  // Abramowitz & Stegun 7.1.26 approximation for normal tail probability
  const z = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 1 - y;
}

function mannWhitneyU(sampleA, sampleB) {
  const a = sampleA.filter(Number.isFinite);
  const b = sampleB.filter(Number.isFinite);
  const n1 = a.length;
  const n2 = b.length;
  if (n1 === 0 || n2 === 0) {
    return { u: null, z: null, pApprox: null, significant95: false, n1, n2 };
  }
  const combined = [
    ...a.map(v => ({ v, group: 0 })),
    ...b.map(v => ({ v, group: 1 }))
  ].sort((x, y) => x.v - y.v);

  let r1 = 0;
  let tieCorrectionSum = 0;
  let i = 0;
  while (i < combined.length) {
    let j = i;
    while (j + 1 < combined.length && combined[j + 1].v === combined[i].v) j++;
    const avgRank = (i + j + 2) / 2;
    const t = j - i + 1;
    if (t > 1) {
      tieCorrectionSum += t * t * t - t;
    }
    for (let k = i; k <= j; k++) {
      if (combined[k].group === 0) r1 += avgRank;
    }
    i = j + 1;
  }

  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const u2 = n1 * n2 - u1;
  const u = Math.min(u1, u2);
  const meanU = (n1 * n2) / 2;
  const totalN = n1 + n2;
  const tieTerm = totalN > 1 ? tieCorrectionSum / (totalN * (totalN - 1)) : 0;
  const varU = (n1 * n2 / 12) * Math.max(0, (totalN + 1) - tieTerm);
  if (varU <= 0) {
    return { u: round3(u), z: 0, pApprox: 1, significant95: false, n1, n2 };
  }
  const z = (u1 - meanU) / Math.sqrt(varU);
  const pApprox = clamp01(erfcApprox(Math.abs(z) / Math.SQRT2));
  return {
    u: round3(u),
    z: round3(z),
    pApprox: round3(pApprox),
    significant95: pApprox < 0.05,
    n1,
    n2
  };
}

function summarizeTelemetryForConv(events) {
  if (!Array.isArray(events) || events.length === 0) {
    return null;
  }
  const durations = [];
  let queryMisses = 0;
  let fallbacks = 0;
  let driftGuardBlocks = 0;
  const matchedConcepts = [];
  const okfVersions = new Set();
  for (const ev of events) {
    if (Number.isFinite(ev.durationMs)) durations.push(ev.durationMs);
    const anoms = Array.isArray(ev.anomalies) ? ev.anomalies : [];
    if (anoms.includes('query_miss')) queryMisses++;
    if (anoms.includes('fallback_used')) fallbacks++;
    if (anoms.includes('unedited_drift_blocked')) driftGuardBlocks++;
    if (ev.okfVersion) okfVersions.add(String(ev.okfVersion));
    if (Array.isArray(ev.matchedConcepts)) {
      for (const mc of ev.matchedConcepts) {
        if (mc && mc.file) matchedConcepts.push(mc);
      }
    }
  }
  return {
    events: events.length,
    queryMisses,
    fallbacks,
    driftGuardBlocks,
    p95LatencyMs: durations.length > 0 ? round3(percentile(durations, 95)) : null,
    matchedConcepts,
    okfVersions: Array.from(okfVersions)
  };
}

function computeSessionEfficacyScore(entry) {
  const gc = entry.gateCompliance || {};
  const fr = entry.friction || {};
  const eff = entry.efficacy || {};
  const gateScore = Number.isFinite(gc.scorePercent) ? gc.scorePercent : 0;

  const qMiss = Array.isArray(fr.queryMisses) ? fr.queryMisses.length : Number(fr.queryMisses || 0);
  const trunc = Array.isArray(fr.truncatedQueries) ? fr.truncatedQueries.length : Number(fr.truncatedQueries || 0);
  const bloat = Array.isArray(fr.contextBloat) ? fr.contextBloat.length : Number(fr.contextBloat || 0);
  const slow = Array.isArray(fr.slowCommands) ? fr.slowCommands.length : Number(fr.slowCommands || 0);

  const retrievalScore = 100 * clamp01(1 - 0.35 * qMiss - 0.25 * trunc - 0.4 * bloat);
  const corrRate = Number(eff.userCorrectionRate || 0);
  const errRate = Number(eff.toolErrorRate || 0);
  const reworkEdits = Number(eff.reworkEdits || 0);
  const reworkScore = 100 * clamp01(1 - Math.min(1, corrRate * 1.5 + errRate * 1.5 + reworkEdits * 0.15));

  const isEditSession = Number(eff.filesModified || 0) > 0 || eff.readsBeforeFirstEdit !== null;
  const explorationScore = isEditSession
    ? 100 * (1 / (1 + Number(eff.readsBeforeFirstEdit || 0) / 5))
    : 75;

  const ctxBytes = Number(eff.okfContextBytes || 0);
  const budgetPenalty = (ctxBytes > 40000 ? 0.6 : (ctxBytes > 15000 ? 0.2 : 0)) + (slow > 0 ? 0.4 : 0);
  const budgetScore = 100 * clamp01(1 - budgetPenalty);

  const total =
    0.20 * gateScore +
    0.25 * retrievalScore +
    0.25 * reworkScore +
    0.20 * explorationScore +
    0.10 * budgetScore;

  return Math.round(total * 10) / 10;
}

function buildCompactEntry(cand, analysis, telemetryJoined) {
  const c = analysis.conversation;
  const eff = c.efficacy || {};
  const fr = c.friction || {};
  const entry = {
    conversationId: cand.id,
    transcriptPath: cand.tPath,
    mtimeMs: cand.mtimeMs,
    analyzerVersion: WAREHOUSE_ANALYZER_VERSION,
    transcriptFormat: c.transcriptFormat || null,
    warning: c.warning || null,
    inferredWorkspace: c.inferredWorkspace || cand.inferredWorkspace || null,
    firstTimestampIso: c.firstTimestampIso || null,
    lastTimestampIso: c.lastTimestampIso || null,
    stepCount: c.stepCount || 0,
    userTurnCount: c.userTurnCount || 0,
    durationMinutes: c.durationMinutes || 0,
    isSubstantive: Boolean(cand.isSubstantive || (c.stepCount >= 6 && c.userTurnCount > 0)),
    tokens: c.tokens || { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    gateCompliance: c.gateCompliance || {
      sessionStartLint: false,
      preWorkQueries: 0,
      conceptCitations: 0,
      preCompletionMaintain: false,
      scorePercent: 0
    },
    efficacy: {
      readsBeforeFirstEdit: eff.readsBeforeFirstEdit !== undefined ? eff.readsBeforeFirstEdit : null,
      totalNonOkfReads: eff.totalNonOkfReads || 0,
      filesModified: eff.filesModified || 0,
      reworkEdits: eff.reworkEdits || 0,
      okfContextBytes: eff.okfContextBytes || 0,
      injectedConcepts: Array.isArray(eff.injectedConcepts) ? eff.injectedConcepts : [],
      citedInjectedConcepts: eff.citedInjectedConcepts || 0,
      conceptUtilizationRate: eff.conceptUtilizationRate !== undefined ? eff.conceptUtilizationRate : null,
      hasOkfBundleInWorkspace: Boolean(eff.hasOkfBundleInWorkspace),
      usedOkf: Boolean(eff.usedOkf),
      userCorrectionRate: eff.userCorrectionRate || 0,
      toolErrorRate: eff.toolErrorRate || 0
    },
    friction: {
      queryMisses: Array.isArray(fr.queryMisses) ? fr.queryMisses.slice(0, 10) : [],
      contextBloat: Array.isArray(fr.contextBloat) ? fr.contextBloat.slice(0, 5) : [],
      truncatedQueries: Array.isArray(fr.truncatedQueries) ? fr.truncatedQueries.slice(0, 5) : [],
      slowCommands: Array.isArray(fr.slowCommands) ? fr.slowCommands.slice(0, 5) : [],
      toolErrors: fr.toolErrors || { total: 0, editFileTargetNotFound: 0, fileDoesNotExist: 0, other: 0 }
    },
    userCorrections: Array.isArray(analysis.userCorrections)
      ? analysis.userCorrections.slice(0, 5).map(u => ({ step: u.step, excerpt: String(u.excerpt || '').slice(0, 200) }))
      : [],
    telemetryJoined: telemetryJoined || null
  };
  entry.efficacyScore = computeSessionEfficacyScore(entry);
  return entry;
}

function getEntrySortMs(entry) {
  if (entry.lastTimestampIso) {
    const ms = new Date(entry.lastTimestampIso).getTime();
    if (!isNaN(ms)) return ms;
  }
  return entry.mtimeMs || 0;
}

function assignDatasetSplits(entries) {
  const substantive = entries
    .filter(e => e.isSubstantive)
    .slice()
    .sort((a, b) => getEntrySortMs(a) - getEntrySortMs(b));

  const counts = { train: 0, val: 0, holdout: 0 };
  if (substantive.length === 0) return counts;

  const wsCounts = new Map();
  for (const e of substantive) {
    if (e.inferredWorkspace) {
      const k = e.inferredWorkspace.toLowerCase();
      wsCounts.set(k, (wsCounts.get(k) || 0) + 1);
    }
  }
  let reservedHoldoutWs = null;
  if (wsCounts.size >= 3) {
    // Pick smallest workspace with <= 25% of substantive sessions for unseen-workspace holdout coverage
    const candidates = Array.from(wsCounts.entries())
      .filter(([, cnt]) => cnt >= 1 && cnt <= Math.max(1, Math.floor(substantive.length * 0.25)))
      .sort((a, b) => a[1] - b[1]);
    if (candidates.length > 0) reservedHoldoutWs = candidates[0][0];
  }

  const n = substantive.length;
  const trainCut = Math.floor(n * 0.6);
  const valCut = Math.floor(n * 0.8);

  for (let i = 0; i < n; i++) {
    const e = substantive[i];
    const wsKey = e.inferredWorkspace ? e.inferredWorkspace.toLowerCase() : '';
    let split;
    if (reservedHoldoutWs && wsKey === reservedHoldoutWs) {
      split = 'holdout';
    } else if (i < trainCut) {
      split = 'train';
    } else if (i < valCut) {
      split = 'val';
    } else {
      split = 'holdout';
    }
    e.split = split;
    counts[split]++;
  }
  return counts;
}

function indexCorpus(options = {}) {
  const warehouseDir = options.warehouseDir || resolveWarehouseDir();
  const archivePath = options.telemetryArchivePath || getTelemetryArchivePath(warehouseDir, options.telemetryPath);
  const forceReindex = Boolean(options.forceReindex);
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : null;
  const workspaceFilter = options.allWorkspaces ? null : (options.workspaceFilter || null);
  const indexObj = loadCorpusIndex(warehouseDir);
  const existing = indexObj.entries || {};
  const archive = loadTelemetryArchive(archivePath);

  const rawCandidates = options.discoverTranscriptCandidates({
    brainDir: options.brainDir || process.env.OKF_BRAIN_DIR || null,
    workspaceFilter,
    resetAtMs: null
  });
  const candidates = limit ? rawCandidates.slice(0, limit) : rawCandidates;

  const activeIds = new Set();
  let indexedCount = 0;
  let cachedCount = 0;
  const updatedMap = workspaceFilter || limit ? { ...existing } : {};

  for (const cand of candidates) {
    activeIds.add(cand.id);
    const prev = existing[cand.id];
    const telemetryJoined = summarizeTelemetryForConv(archive.byConversationId.get(cand.id));
    if (
      !forceReindex &&
      prev &&
      prev.mtimeMs === cand.mtimeMs &&
      prev.analyzerVersion === WAREHOUSE_ANALYZER_VERSION &&
      prev.transcriptPath === cand.tPath
    ) {
      prev.telemetryJoined = telemetryJoined;
      prev.efficacyScore = computeSessionEfficacyScore(prev);
      updatedMap[cand.id] = prev;
      cachedCount++;
      continue;
    }
    const analysis = options.analyzeSingleTranscript(cand.tPath, cand.id, { resetAtMs: null });
    updatedMap[cand.id] = buildCompactEntry(cand, analysis, telemetryJoined);
    indexedCount++;
  }

  indexObj.entries = updatedMap;
  const indexPath = saveCorpusIndex(warehouseDir, indexObj);
  const entries = Object.values(updatedMap).filter(e => !workspaceFilter && !limit ? activeIds.has(e.conversationId) : true);
  entries.sort((a, b) => getEntrySortMs(b) - getEntrySortMs(a));
  const filteredEntries = workspaceFilter || limit
    ? entries.filter(e => activeIds.has(e.conversationId))
    : entries;

  return {
    warehouseDir,
    indexPath,
    archivePath,
    indexedCount,
    cachedCount,
    totalEntries: filteredEntries.length,
    entries: filteredEntries,
    telemetryArchiveEvents: archive.events
  };
}

function summarizeCohortMetrics(group) {
  const readsBefore = group
    .map(e => e.efficacy && e.efficacy.readsBeforeFirstEdit)
    .filter(Number.isFinite);
  const reworks = group.map(e => (e.efficacy && e.efficacy.reworkEdits) || 0);
  const corrRates = group.map(e => (e.efficacy && e.efficacy.userCorrectionRate) || 0);
  const errRates = group.map(e => (e.efficacy && e.efficacy.toolErrorRate) || 0);
  const durations = group.map(e => e.durationMinutes || 0);
  const scores = group.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));

  return {
    count: group.length,
    medianReadsBeforeFirstEdit: readsBefore.length ? round3(median(readsBefore)) : null,
    meanReadsBeforeFirstEdit: readsBefore.length ? round3(mean(readsBefore)) : null,
    meanReworkEdits: group.length ? round3(mean(reworks)) : null,
    meanUserCorrectionRate: group.length ? round3(mean(corrRates)) : null,
    meanToolErrorRate: group.length ? round3(mean(errRates)) : null,
    medianDurationMinutes: group.length ? round3(median(durations)) : null,
    efficacyScore: bootstrapMeanCI(scores)
  };
}

function buildCohortComparison(groupA, groupB) {
  const statsA = summarizeCohortMetrics(groupA);
  const statsB = summarizeCohortMetrics(groupB);
  const scoresA = groupA.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));
  const scoresB = groupB.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));
  const readsA = groupA.map(e => e.efficacy && e.efficacy.readsBeforeFirstEdit).filter(Number.isFinite);
  const readsB = groupB.map(e => e.efficacy && e.efficacy.readsBeforeFirstEdit).filter(Number.isFinite);

  return {
    groupA: statsA,
    groupB: statsB,
    efficacyScoreDelta: (statsA.efficacyScore.mean !== null && statsB.efficacyScore.mean !== null)
      ? round3(statsA.efficacyScore.mean - statsB.efficacyScore.mean)
      : null,
    efficacyScoreTest: mannWhitneyU(scoresA, scoresB),
    readsBeforeFirstEditTest: mannWhitneyU(readsA, readsB)
  };
}

function computeCohortReport(entries, telemetryArchiveEvents = [], judgments = []) {
  const substantive = entries.filter(e => e.isSubstantive);
  const splitCounts = assignDatasetSplits(entries);

  const byRuntime = {};
  const workspaces = new Set();
  const okfWorkspaces = new Set();
  let unrecognizedCount = 0;

  for (const e of entries) {
    const fmt = e.transcriptFormat || 'unknown';
    byRuntime[fmt] = (byRuntime[fmt] || 0) + 1;
    if (fmt === 'unrecognized') unrecognizedCount++;
    if (e.inferredWorkspace) {
      const k = e.inferredWorkspace.toLowerCase();
      workspaces.add(k);
      if (e.efficacy && e.efficacy.hasOkfBundleInWorkspace) okfWorkspaces.add(k);
    }
  }

  const okfUsed = substantive.filter(e => e.efficacy && e.efficacy.usedOkf);
  const okfNotUsed = substantive.filter(e => !e.efficacy || !e.efficacy.usedOkf);
  const inOkfWs = substantive.filter(e => e.efficacy && e.efficacy.hasOkfBundleInWorkspace);
  const okfGrounded = inOkfWs.filter(e => e.efficacy && e.efficacy.usedOkf);
  const okfSkipped = inOkfWs.filter(e => !e.efficacy || !e.efficacy.usedOkf);

  // Concept utility across transcripts + archived telemetry
  const conceptStats = new Map();
  function ensureConcept(name) {
    if (!conceptStats.has(name)) {
      conceptStats.set(name, { concept: name, injections: 0, citations: 0, byteSamples: [] });
    }
    return conceptStats.get(name);
  }
  for (const e of substantive) {
    const injected = (e.efficacy && Array.isArray(e.efficacy.injectedConcepts)) ? e.efficacy.injectedConcepts : [];
    const citedRatio = (e.efficacy && Number.isFinite(e.efficacy.conceptUtilizationRate))
      ? e.efficacy.conceptUtilizationRate
      : 0;
    for (const c of injected) {
      const st = ensureConcept(c);
      st.injections++;
      st.citations += citedRatio >= 1 ? 1 : 0;
    }
    if (e.telemetryJoined && Array.isArray(e.telemetryJoined.matchedConcepts)) {
      for (const mc of e.telemetryJoined.matchedConcepts) {
        if (!mc || !mc.file) continue;
        const st = ensureConcept(mc.file);
        if (Number.isFinite(mc.bytes)) st.byteSamples.push(mc.bytes);
      }
    }
  }
  for (const ev of telemetryArchiveEvents) {
    if (Array.isArray(ev.matchedConcepts)) {
      for (const mc of ev.matchedConcepts) {
        if (!mc || !mc.file) continue;
        const st = ensureConcept(mc.file);
        st.injections++;
        if (Number.isFinite(mc.bytes)) st.byteSamples.push(mc.bytes);
      }
    }
  }
  const conceptUtility = Array.from(conceptStats.values()).map(st => {
    const avgBytes = st.byteSamples.length ? Math.round(mean(st.byteSamples)) : null;
    const utilizationRate = st.injections > 0 ? round3(Math.min(1, st.citations / st.injections)) : 0;
    let flag = 'healthy';
    if (avgBytes !== null && avgBytes > 12000) flag = 'oversized';
    else if (st.injections >= 5 && utilizationRate < 0.1) flag = 'low-utility';
    return {
      concept: st.concept,
      injections: st.injections,
      citations: st.citations,
      utilizationRate,
      avgBytes,
      flag
    };
  }).sort((a, b) => b.injections - a.injections);

  // Failure clusters ranked by frequency * severity
  const clusterDefs = new Map();
  function bumpCluster(id, meta, example) {
    if (!clusterDefs.has(id)) {
      clusterDefs.set(id, {
        id,
        track: meta.track,
        category: meta.category,
        label: meta.label,
        frequency: 0,
        severityWeight: meta.severityWeight,
        impactScore: 0,
        examples: []
      });
    }
    const c = clusterDefs.get(id);
    c.frequency++;
    c.impactScore = round3(c.frequency * c.severityWeight);
    if (example && c.examples.length < 5 && !c.examples.includes(example)) {
      c.examples.push(example);
    }
  }

  for (const e of substantive) {
    const fr = e.friction || {};
    for (const m of (fr.queryMisses || [])) {
      if (m.mode === 'search') {
        bumpCluster('search-miss', {
          track: 'bundle',
          category: 'search-coverage',
          label: 'Search query misses across OKF bundles',
          severityWeight: 2.0
        }, m.missedTarget);
      } else {
        bumpCluster('file-miss', {
          track: 'bundle',
          category: 'concept-coverage',
          label: 'Unresolved file query misses',
          severityWeight: 3.0
        }, m.missedTarget);
      }
    }
    if ((fr.truncatedQueries || []).length > 0) {
      bumpCluster('query-truncation', {
        track: 'skill',
        category: 'context-truncation',
        label: 'okf-query outputs exceeding CLI 9.5KB truncation ceiling',
        severityWeight: 3.5
      }, e.conversationId);
    }
    if ((fr.contextBloat || []).length > 0) {
      bumpCluster('context-bloat', {
        track: 'skill',
        category: 'context-budget',
        label: 'okf-query context bloat (>40KB)',
        severityWeight: 4.0
      }, e.conversationId);
    }
    if ((fr.toolErrors && fr.toolErrors.editFileTargetNotFound) > 0) {
      bumpCluster('edit-target-not-found', {
        track: 'skill',
        category: 'editing-ergonomics',
        label: 'edit_file target-not-found errors',
        severityWeight: 1.5
      }, e.conversationId);
    }
    if (e.efficacy && e.efficacy.hasOkfBundleInWorkspace && e.gateCompliance && e.gateCompliance.scorePercent < 100) {
      bumpCluster('gate-skip', {
        track: 'skill',
        category: 'steering-compliance',
        label: 'OKF-enabled sessions skipping steering gates',
        severityWeight: 2.5
      }, e.conversationId);
    }
    if ((e.userCorrections || []).length > 0) {
      bumpCluster('user-corrections', {
        track: 'bundle',
        category: 'lesson-extraction',
        label: 'Recurring user corrections requiring guardrails or ranking fixes',
        severityWeight: 2.2
      }, e.userCorrections[0].excerpt);
    }
  }
  const telDurations = telemetryArchiveEvents.map(ev => ev.durationMs).filter(Number.isFinite);
  const p95TelemetryLatencyMs = telDurations.length ? round3(percentile(telDurations, 95)) : null;
  let driftGuardBlockCount = 0;
  for (const ev of telemetryArchiveEvents) {
    if (Array.isArray(ev.anomalies) && ev.anomalies.includes('unedited_drift_blocked')) {
      driftGuardBlockCount++;
    }
  }
  if (driftGuardBlockCount >= 3) {
    bumpCluster('drift-guard-blocks', {
      track: 'bundle',
      category: 'drift-guard',
      label: 'Frequent unedited_drift_blocked events from okf-maintain',
      severityWeight: 1.8
    }, `${driftGuardBlockCount} block(s)`);
  }
  for (const cu of conceptUtility) {
    if (cu.flag === 'oversized') {
      bumpCluster('oversized-concepts', {
        track: 'bundle',
        category: 'context-budget',
        label: 'Oversized concepts (>12KB) inflating query context',
        severityWeight: 2.5
      }, cu.concept);
    }
  }

  const failureClusters = Array.from(clusterDefs.values()).sort((a, b) => b.impactScore - a.impactScore);

  const byAttribution = {};
  const byRootCause = {};
  for (const j of judgments) {
    if (j.okfAttribution) byAttribution[j.okfAttribution] = (byAttribution[j.okfAttribution] || 0) + 1;
    if (j.rootCauseBucket) byRootCause[j.rootCauseBucket] = (byRootCause[j.rootCauseBucket] || 0) + 1;
  }
  const judgeTotal = judgments.length;
  const hurtRate = judgeTotal > 0
    ? round3(((byAttribution.hurt_noise || 0) + (byAttribution.hurt_stale || 0)) / judgeTotal)
    : null;
  const absentNeededRate = judgeTotal > 0
    ? round3((byAttribution.absent_needed || 0) / judgeTotal)
    : null;

  const okfSorted = okfUsed.slice().sort((a, b) => getEntrySortMs(b) - getEntrySortMs(a));
  const okfScores = okfSorted.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));
  const rolling20 = okfScores.slice(0, 20);
  const allSubstantiveScores = substantive.map(e => Number.isFinite(e.efficacyScore) ? e.efficacyScore : computeSessionEfficacyScore(e));

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      totalConversations: entries.length,
      substantiveConversations: substantive.length,
      byRuntime,
      unrecognizedCount,
      workspaceCount: workspaces.size,
      okfEnabledWorkspaces: okfWorkspaces.size,
      telemetryArchiveEvents: telemetryArchiveEvents.length,
      p95TelemetryLatencyMs,
      splits: splitCounts
    },
    cohorts: {
      okfUsedVsNotUsed: buildCohortComparison(okfUsed, okfNotUsed),
      withinOkfWorkspaces: buildCohortComparison(okfGrounded, okfSkipped)
    },
    conceptUtility,
    failureClusters,
    judgeSummary: {
      totalJudged: judgeTotal,
      byAttribution,
      byRootCause,
      hurtRate,
      absentNeededRate
    },
    compositeScore: {
      overallSubstantive: bootstrapMeanCI(allSubstantiveScores),
      okfUsed: bootstrapMeanCI(okfScores),
      okfUsedStdDev: okfScores.length >= 2 ? round3(stdDev(okfScores)) : 0,
      rollingLast20Okf: rolling20.length ? {
        count: rolling20.length,
        mean: round3(mean(rolling20)),
        ci: bootstrapMeanCI(rolling20)
      } : { count: 0, mean: null, ci: { mean: null, low95: null, high95: null, n: 0 } }
    }
  };
}

module.exports = {
  WAREHOUSE_ANALYZER_VERSION,
  resolveWarehouseDir,
  getCorpusIndexPath,
  getTelemetryArchivePath,
  atomicWriteJson,
  loadCorpusIndex,
  saveCorpusIndex,
  loadTelemetryArchive,
  mean,
  median,
  percentile,
  stdDev,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore,
  assignDatasetSplits,
  indexCorpus,
  computeCohortReport
};
