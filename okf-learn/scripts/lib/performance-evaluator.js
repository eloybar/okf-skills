const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseFrontmatter, debugLog } = require('./okf-core.js');
const { createBundleRemediation } = require('./bundle-remediation.js');
const { createTranscriptAnalyzer } = require('./transcript-analyzer.js');

const {
  inferWorkspaceFromPath,
  walkBundleConcepts,
  getCachedBundleConcepts,
  isRootHygieneQueryTarget,
  isQueryMissResolvedInBundle
} = createBundleRemediation({ parseFrontmatter });

const {
  matchesWorkspaceFilter,
  analyzeSingleTranscript,
  discoverTranscriptCandidates
} = createTranscriptAnalyzer({
  inferWorkspaceFromPath,
  getCachedBundleConcepts,
  isRootHygieneQueryTarget,
  isQueryMissResolvedInBundle
});

function resolveSkillLearningsPath(args = []) {
  const idx = args.indexOf('--learnings');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_SKILL_LEARNINGS_PATH) return path.resolve(process.env.OKF_SKILL_LEARNINGS_PATH);
  return path.join(os.homedir(), '.okf', 'skill-learnings.jsonl');
}

function resolveLearnStatePath(args = [], telPathOverride = null) {
  const idx = args.indexOf('--state');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_LEARN_STATE_PATH) return path.resolve(process.env.OKF_LEARN_STATE_PATH);
  const telIdx = args.indexOf('--telemetry');
  if (telIdx !== -1 && args[telIdx + 1]) {
    return path.join(path.dirname(path.resolve(args[telIdx + 1])), 'learn-state.json');
  }
  if (process.env.OKF_TELEMETRY_PATH) {
    return path.join(path.dirname(path.resolve(process.env.OKF_TELEMETRY_PATH)), 'learn-state.json');
  }
  if (telPathOverride) {
    return path.join(path.dirname(path.resolve(telPathOverride)), 'learn-state.json');
  }
  return path.join(os.homedir(), '.okf', 'learn-state.json');
}

function readResetTimestampMs(statePath) {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (data && data.resetAt) {
      const ms = new Date(data.resetAt).getTime();
      return isNaN(ms) ? null : ms;
    }
  } catch (e) {
    debugLog('learn-readResetTimestampMs', e);
  }
  return null;
}

function recordSkillLearning({ workspaceRoot, skill, category, message }, args = []) {
  const learningsPath = resolveSkillLearningsPath(args);
  const dir = path.dirname(learningsPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = {
    timestamp: new Date().toISOString(),
    workspaceRoot: workspaceRoot || process.cwd(),
    skill: skill || 'okf-skills',
    category: category || 'general',
    message
  };
  fs.appendFileSync(learningsPath, JSON.stringify(payload) + '\n', 'utf8');
  return { success: true, note: payload, learningsPath };
}

function isOkfSkillsWorkspace(dir) {
  if (!dir) return false;
  return (
    fs.existsSync(path.join(dir, 'okf-maintain', 'scripts', 'maintain.js')) &&
    fs.existsSync(path.join(dir, 'okf-query', 'scripts', 'query.js'))
  );
}

function archiveFileBeforeClear(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.trim()) return null;
    const ext = path.extname(filePath);
    const base = filePath.slice(0, filePath.length - ext.length);
    const backupPath = `${base}.prev${ext}`;
    fs.writeFileSync(backupPath, content, 'utf8');
    return backupPath;
  } catch (e) {
    return null;
  }
}

function evaluateSkillsPerformance(options = {}) {
  const brainDir = options.brainDir || process.env.OKF_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  const telemetryPath = options.telemetryPath;
  const skillLearningsPath = options.skillLearningsPath || resolveSkillLearningsPath();
  const statePath = options.statePath || resolveLearnStatePath([], telemetryPath);
  const resetAtMs = options.resetAtMs !== undefined ? options.resetAtMs : readResetTimestampMs(statePath);
  const workspaceRoot = options.workspaceRoot || process.cwd();
  const bundleRoot = options.bundleRoot || (fs.existsSync(path.join(workspaceRoot, 'docs', 'okf')) ? path.join(workspaceRoot, 'docs', 'okf') : path.join(workspaceRoot, 'okf'));
  const excludeConvId = options.excludeConversationId || process.env.OKF_CURRENT_CONVERSATION_ID || null;
  let targetConvId = options.conversationId || null;

  const effectiveWorkspaceFilter = options.allWorkspaces
    ? null
    : (options.workspaceFilter || (!targetConvId && !options.brainDir && !isOkfSkillsWorkspace(workspaceRoot) ? workspaceRoot : null));

  const candidates = discoverTranscriptCandidates({
    brainDir: options.brainDir || process.env.OKF_BRAIN_DIR || null,
    excludeConversationId: excludeConvId,
    resetAtMs,
    workspaceFilter: effectiveWorkspaceFilter
  });

  if (!targetConvId && candidates.length > 0) {
    // Smart --latest: prefer the most recent substantive session (completed reply and not a pure /okf-learn meta-session)
    // so running /okf-learn automatically evaluates the prior real coding session.
    const substantive = candidates.find(c => c.isSubstantive);
    targetConvId = (substantive || candidates[0]).id;
  }

  const telemetry = {
    totalEvents: 0,
    bySkill: {},
    queryMisses: [],
    fallbacksUsed: [],
    contextBloats: [],
    slowRuns: [],
    driftGuardBlocks: []
  };

  if (telemetryPath && fs.existsSync(telemetryPath)) {
    try {
      const rawTel = fs.readFileSync(telemetryPath, 'utf8').trim();
      if (rawTel) {
        for (const line of rawTel.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (effectiveWorkspaceFilter && !matchesWorkspaceFilter(ev.workspaceRoot, effectiveWorkspaceFilter)) {
            continue;
          }
          telemetry.totalEvents++;
          telemetry.bySkill[ev.skill] = (telemetry.bySkill[ev.skill] || 0) + 1;
          const anoms = Array.isArray(ev.anomalies) ? ev.anomalies : [];
          if (anoms.includes('query_miss')) {
            if (!isQueryMissResolvedInBundle(ev.mode || 'file', ev.query, ev.workspaceRoot)) {
              telemetry.queryMisses.push({ timestamp: ev.timestamp, mode: ev.mode || 'file', query: ev.query, workspaceRoot: ev.workspaceRoot });
            }
          }
          if (anoms.includes('fallback_used')) {
            telemetry.fallbacksUsed.push({ timestamp: ev.timestamp, query: ev.query, matchTiers: ev.matchTiers, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('context_bloat')) {
            telemetry.contextBloats.push({ timestamp: ev.timestamp, query: ev.query, outputBytes: ev.outputBytes, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('slow_exec')) {
            telemetry.slowRuns.push({ timestamp: ev.timestamp, skill: ev.skill, durationMs: ev.durationMs, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('unedited_drift_blocked')) {
            telemetry.driftGuardBlocks.push({
              timestamp: ev.timestamp,
              workspaceRoot: ev.workspaceRoot,
              updatedCount: ev.updatedCount,
              ...(typeof ev.blockedCount === 'number' ? { blockedCount: ev.blockedCount } : {})
            });
          }
        }
      }
    } catch (e) {}
  }

  const skillLearningsQueue = [];
  if (skillLearningsPath && fs.existsSync(skillLearningsPath)) {
    try {
      const rawNotes = fs.readFileSync(skillLearningsPath, 'utf8').trim();
      if (rawNotes) {
        for (const line of rawNotes.split(/\r?\n/)) {
          if (!line.trim()) continue;
          skillLearningsQueue.push(JSON.parse(line));
        }
      }
    } catch (e) {}
  }

  const learningSignals = {
    userCorrections: [],
    oversizedConcepts: []
  };

  if (fs.existsSync(bundleRoot)) {
    const concepts = walkBundleConcepts(bundleRoot, bundleRoot);
    for (const c of concepts) {
      if (c.bodyLength > 12000) {
        learningSignals.oversizedConcepts.push({
          file: c.file,
          title: c.frontmatter.title || c.file,
          bodyChars: c.bodyLength
        });
      }
    }
  }

  let targetTranscriptPath = null;
  if (targetConvId) {
    if (targetConvId.endsWith('.jsonl') && fs.existsSync(targetConvId)) {
      targetTranscriptPath = path.resolve(targetConvId);
      targetConvId = path.basename(targetConvId, '.jsonl');
    } else {
      const matchedCandidate = candidates.find(c => c.id === targetConvId);
      if (matchedCandidate) {
        targetTranscriptPath = matchedCandidate.tPath;
      } else {
        const agyFallback = path.join(brainDir, targetConvId, '.system_generated', 'logs', 'transcript.jsonl');
        const flatFallback = path.join(brainDir, `${targetConvId}.jsonl`);
        targetTranscriptPath = fs.existsSync(flatFallback) ? flatFallback : agyFallback;
      }
    }
  }
  const { conversation, userCorrections } = analyzeSingleTranscript(targetTranscriptPath, targetConvId, { resetAtMs });
  learningSignals.userCorrections = userCorrections;

  const recentSessions = [];
  if (options.recentLimit && options.recentLimit > 0 && candidates.length > 0) {
    const substantiveCandidates = candidates.filter(c => c.isSubstantive);
    const pool = substantiveCandidates.length > 0 ? substantiveCandidates : candidates;
    for (const cand of pool.slice(0, options.recentLimit)) {
      const { conversation: cSummary, userCorrections: cCorrections } = analyzeSingleTranscript(cand.tPath, cand.id, { resetAtMs });
      recentSessions.push({
        conversationId: cand.id,
        transcriptFormat: cSummary.transcriptFormat,
        inferredWorkspace: cSummary.inferredWorkspace,
        stepCount: cSummary.stepCount,
        userTurnCount: cSummary.userTurnCount,
        scorePercent: cSummary.gateCompliance.scorePercent,
        queryMisses: cSummary.friction.queryMisses.length,
        contextBloat: cSummary.friction.contextBloat.length,
        truncatedQueries: cSummary.friction.truncatedQueries.length,
        stopGateBlocks: cSummary.friction.stopGateBlocks.length,
        userCorrections: cCorrections.length,
        toolErrors: cSummary.friction.toolErrors.total
      });
    }
  }

  const recommendations = [];
  if (skillLearningsQueue.length > 0) {
    recommendations.push({
      priority: 'HIGH',
      category: 'skill-backlog',
      message: `${skillLearningsQueue.length} queued skill-level learning note(s) in ~/.okf/skill-learnings.jsonl (${skillLearningsQueue.map(n => `[${n.skill}] ${n.message}`).slice(0, 3).join('; ')}). Apply inside okf-skills and clear with "node okf-learn/scripts/learn.js --clear-notes".`
    });
  }
  if (conversation.friction.queryMisses.length > 0 || telemetry.queryMisses.length > 0) {
    const currentWsNorm = path.resolve(workspaceRoot).replace(/\\/g, '/').toLowerCase();
    const allMisses = [
      ...conversation.friction.queryMisses.map(m => ({
        mode: m.mode || (m.missedTarget === '(search query)' ? 'search' : 'file'),
        target: m.missedTarget,
        workspaceRoot: conversation.inferredWorkspace || null
      })),
      ...telemetry.queryMisses.map(m => ({
        mode: m.mode || 'file',
        target: m.query,
        workspaceRoot: m.workspaceRoot || null
      }))
    ].filter(m => m.target);
    const fileMissMap = new Map();
    for (const m of allMisses) {
      if (m.mode === 'search') continue;
      const normTarget = m.target.replace(/\\/g, '/');
      const wsNorm = m.workspaceRoot ? path.resolve(m.workspaceRoot).replace(/\\/g, '/') : null;
      const isExternal = wsNorm && wsNorm.toLowerCase() !== currentWsNorm;
      const dedupKey = `${normTarget.toLowerCase()}|${isExternal ? wsNorm.toLowerCase() : ''}`;
      if (!fileMissMap.has(dedupKey)) {
        fileMissMap.set(dedupKey, { target: normTarget, workspaceRoot: isExternal ? wsNorm : null });
      }
    }
    const fileMissEntries = Array.from(fileMissMap.values()).slice(0, 5);
    const searchMissMap = new Map();
    for (const m of allMisses) {
      if (m.mode !== 'search') continue;
      const wsNorm = m.workspaceRoot ? path.resolve(m.workspaceRoot).replace(/\\/g, '/') : null;
      const isExternal = wsNorm && wsNorm.toLowerCase() !== currentWsNorm;
      const dedupKey = `${m.target.toLowerCase()}|${isExternal ? wsNorm.toLowerCase() : ''}`;
      if (!searchMissMap.has(dedupKey)) {
        searchMissMap.set(dedupKey, { target: m.target, workspaceRoot: isExternal ? wsNorm : null });
      }
    }
    const searchMissEntries = Array.from(searchMissMap.values()).slice(0, 5);
    if (fileMissEntries.length > 0) {
      const hasExternal = fileMissEntries.some(e => e.workspaceRoot);
      const formattedTargets = fileMissEntries
        .map(e => (e.workspaceRoot ? `${e.target} [in ${e.workspaceRoot}]` : e.target))
        .join(', ');
      const bindHint = hasExternal
        ? 'node okf-learn/scripts/learn.js --bind <file> --concept <concept> --bundle <workspace>/docs/okf'
        : 'node okf-learn/scripts/learn.js --bind <file> --concept <concept>';
      recommendations.push({
        priority: 'HIGH',
        category: 'concept-coverage',
        message: `Bind missed files in docs/okf/ concepts using "${bindHint}" for queried paths (${formattedTargets}).`
      });
    }
    if (searchMissEntries.length > 0) {
      const formattedSearchTargets = searchMissEntries
        .map(e => (e.workspaceRoot ? `${e.target} [in ${e.workspaceRoot}]` : e.target))
        .join(', ');
      recommendations.push({
        priority: 'MED',
        category: 'search-coverage',
        message: `Add missing search keywords/tags to relevant concepts (or author a new concept) for missed search queries (${formattedSearchTargets}).`
      });
    }
  }
  if (
    conversation.friction.contextBloat.length > 0 ||
    telemetry.contextBloats.length > 0 ||
    learningSignals.oversizedConcepts.length > 0
  ) {
    recommendations.push({
      priority: 'HIGH',
      category: 'context-budget',
      message: 'Large query output or oversized concept (>12KB) detected. Split oversized concepts or narrow resource/sources bindings.'
    });
  } else if (conversation.friction.truncatedQueries.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'context-truncation',
      message: `Detected ${conversation.friction.truncatedQueries.length} okf-query output(s) truncated by the CLI tool output ceiling (>9.5KB). Upgrade okf-query or narrow resource/sources bindings (or pass --budget <bytes>).`
    });
  }
  if (learningSignals.userCorrections.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'lesson-extraction',
      message: `Detected ${learningSignals.userCorrections.length} corrective user turn(s). Review learningSignals.userCorrections and codify durable constraints in the relevant OKF concept.`
    });
  }
  if (conversation.friction.slowCommands.length > 0 || telemetry.slowRuns.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'performance',
      message: 'OKF CLI command exceeded wait threshold or backgrounded. Ensure git commit batching is active or increase WaitMsBeforeAsync.'
    });
  }
  if (conversation.friction.stopGateBlocks.length > 0) {
    const counts = {};
    for (const b of conversation.friction.stopGateBlocks) {
      const k = b.kind || 'other';
      counts[k] = (counts[k] || 0) + 1;
    }
    const breakdown = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
    recommendations.push({
      priority: 'MED',
      category: 'stop-gate',
      message: `Detected ${conversation.friction.stopGateBlocks.length} [OKF Stop Gate] block(s) (${breakdown}). Review whether they reflect real drift/ops gaps or false-positive hook triggers.`
    });
  }
  if (telemetry.driftGuardBlocks.length >= 3) {
    recommendations.push({
      priority: 'MED',
      category: 'drift-guard',
      message: `OKF Drift Guard blocked unedited concept syncs ${telemetry.driftGuardBlocks.length} time(s) in telemetry. Update affected concept prose before running okf-maintain, or pass --ack-no-doc-change when code changes do not affect documented contracts.`
    });
  }
  if (conversation.friction.toolErrors.editFileTargetNotFound > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'editing-ergonomics',
      message: `Detected ${conversation.friction.toolErrors.editFileTargetNotFound} edit_file target-not-found error(s). On Windows CRLF files, use single-line Target strings or read exact line ranges before editing.`
    });
  }
  if (conversation.found && conversation.gateCompliance.scorePercent < 100) {
    const isManualRescue = conversation.gateCompliance.manualMaintainInvoked && !conversation.gateCompliance.preCompletionMaintain;
    recommendations.push({
      priority: 'HIGH',
      category: 'gate-compliance',
      message: isManualRescue
        ? `OKF Steering Gate compliance was ${conversation.gateCompliance.scorePercent}% because /okf-maintain had to be manually invoked by the user after prior work. Run okf-maintain proactively before reporting completion (including after live troubleshooting/ops or durable findings).`
        : `OKF Steering Gate compliance was ${conversation.gateCompliance.scorePercent}%. Ensure pre-edit lint --drift, pre-work query, concept citations, and pre-completion maintain run when modifying code.`
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      priority: 'LOW',
      category: 'healthy',
      message: 'All OKF gates passed with zero query misses, context bloat, or slow commands.'
    });
  }

  return {
    success: true,
    conversation,
    recentSessions,
    telemetry,
    skillLearningsQueue,
    learningSignals,
    recommendations
  };
}

module.exports = {
  resolveSkillLearningsPath,
  resolveLearnStatePath,
  readResetTimestampMs,
  recordSkillLearning,
  isOkfSkillsWorkspace,
  archiveFileBeforeClear,
  evaluateSkillsPerformance
};
