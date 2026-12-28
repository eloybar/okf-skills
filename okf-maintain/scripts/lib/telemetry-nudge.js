const fs = require('fs');
const path = require('path');
const os = require('os');

function createTelemetryNudge({ resolveTelemetryPath }) {
const ROOT_HYGIENE_FILES = new Set([
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig',
  '.nvmrc', '.node-version', '.npmrc', '.yarnrc', '.yarnrc.yml',
  '.prettierignore', '.eslintignore', '.dockerignore', '.stylelintignore',
  'license', 'license.md', 'license.txt', 'skills-lock.json',
  'agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', '.clinerules'
]);

const PLANNING_OR_SCRATCH_RE = /(?:^|\/)(?:docs\/superpowers|\.(?:superpowers|agents|claude|gemini|scratch)|scratch|scratchpad)\//i;
const OS_TEMP_PATH_RE = /(?:^|\/)(?:AppData\/Local\/Temp|private\/tmp|var\/folders)\//i;

function isRootHygieneQueryTarget(rawTarget, workspaceRoot = null) {
  if (!rawTarget || typeof rawTarget !== 'string') return false;
  const cleanedTarget = rawTarget.replace(/\s*\(repository hygiene\/config file[^)]*\)\s*$/i, '').trim();
  const parts = cleanedTarget.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every(part => {
    const isAbsLike = path.isAbsolute(part) || /^[A-Za-z]:[\\/]/.test(part);
    if (workspaceRoot && isAbsLike) {
      const rel = path.relative(path.resolve(workspaceRoot), path.resolve(part));
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
        return true;
      }
      const relNorm = rel.replace(/\\/g, '/');
      if (PLANNING_OR_SCRATCH_RE.test(relNorm)) return true;
      return ROOT_HYGIENE_FILES.has(path.basename(relNorm).toLowerCase());
    }
    const norm = part.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (PLANNING_OR_SCRATCH_RE.test(norm)) return true;
    if (!workspaceRoot && (OS_TEMP_PATH_RE.test(norm) || /^\/tmp\//i.test(part.replace(/\\/g, '/')))) {
      return true;
    }
    const base = path.basename(norm).toLowerCase();
    return ROOT_HYGIENE_FILES.has(base);
  });
}

function checkSessionAnomaliesForNudge(workspaceRoot, args = []) {
  const telPath = resolveTelemetryPath(args);
  if (!telPath || !fs.existsSync(telPath)) return null;
  try {
    const raw = fs.readFileSync(telPath, 'utf8').trim();
    if (!raw) return null;
    const wsNorm = path.resolve(workspaceRoot).toLowerCase();
    const entries = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        try { return JSON.parse(line); } catch (e) { return null; }
      })
      .filter(e => e && e.workspaceRoot && path.resolve(e.workspaceRoot).toLowerCase() === wsNorm);

    let lastMaintainIdx = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].skill === 'okf-maintain' && entries[i].mode === 'sync') {
        lastMaintainIdx = i;
        break;
      }
    }

    const recentWindowMs = 60 * 60 * 1000;
    const nowMs = Date.now();
    const slice = entries.slice(lastMaintainIdx + 1).filter(e => {
      const t = e.timestamp ? new Date(e.timestamp).getTime() : nowMs;
      return isNaN(t) || (nowMs - t <= recentWindowMs);
    });
    if (slice.length === 0) return null;

    let queryMisses = 0;
    let contextBloats = 0;
    let slowRuns = 0;
    const missedQueries = [];
    for (const e of slice) {
      const anoms = Array.isArray(e.anomalies) ? e.anomalies : [];
      if (anoms.includes('query_miss')) {
        if (e.mode !== 'search' && isRootHygieneQueryTarget(e.query, e.workspaceRoot || workspaceRoot)) continue;
        queryMisses++;
        if (e.query) missedQueries.push(e.query);
      }
      if (anoms.includes('context_bloat')) contextBloats++;
      if (anoms.includes('slow_exec')) slowRuns++;
    }

    if (queryMisses === 0 && contextBloats === 0 && slowRuns === 0) return null;
    const parts = [];
    if (queryMisses > 0) {
      const uniqueMissed = Array.from(new Set(missedQueries)).slice(0, 3);
      const missedSuffix = uniqueMissed.length > 0 ? ` [${uniqueMissed.join(', ')}]` : '';
      parts.push(`${queryMisses} query miss${queryMisses === 1 ? '' : 'es'}${missedSuffix}`);
    }
    if (contextBloats > 0) parts.push(`${contextBloats} bloated output${contextBloats === 1 ? '' : 's'}`);
    if (slowRuns > 0) parts.push(`${slowRuns} slow run${slowRuns === 1 ? '' : 's'}`);
    return `💡 [OKF Self-Improvement] Session telemetry recorded ${parts.join(', ')} — invoke okf-learn (run "node okf-learn/scripts/learn.js --latest" or "node okf-maintain/scripts/maintain.js --evaluate --latest") to inspect and remediate.`;
  } catch (e) {
    return null;
  }
}

function fileUriToPath(uri) {
  let cleaned = uri.replace(/^file:\/\/\/?/, '');
  try { cleaned = decodeURIComponent(cleaned); } catch (e) {}
  if (process.platform !== 'win32' && !cleaned.startsWith('/')) {
    cleaned = '/' + cleaned;
  }
  return path.normalize(cleaned);
}

function evaluateSkillsPerformance(options = {}) {
  const siblingLearnScript = path.resolve(__dirname, '..', '..', '..', 'okf-learn', 'scripts', 'learn.js');
  if (fs.existsSync(siblingLearnScript)) {
    try {
      const learnMod = require(siblingLearnScript);
      if (learnMod && typeof learnMod.evaluateSkillsPerformance === 'function') {
        return learnMod.evaluateSkillsPerformance(options);
      }
    } catch (e) {}
  }

  const brainDir = options.brainDir || process.env.OKF_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  const telemetryPath = options.telemetryPath;
  let targetConvId = options.conversationId || null;

  if (!targetConvId && fs.existsSync(brainDir)) {
    const candidates = [];
    for (const entry of fs.readdirSync(brainDir)) {
      const tPath = path.join(brainDir, entry, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(tPath)) {
        try {
          candidates.push({ id: entry, mtimeMs: fs.statSync(tPath).mtimeMs });
        } catch (e) {}
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (candidates.length > 0) {
      targetConvId = candidates[0].id;
    }
  }

  const telemetry = {
    totalEvents: 0,
    bySkill: {},
    queryMisses: [],
    fallbacksUsed: [],
    contextBloats: [],
    slowRuns: []
  };

  if (telemetryPath && fs.existsSync(telemetryPath)) {
    try {
      const rawTel = fs.readFileSync(telemetryPath, 'utf8').trim();
      if (rawTel) {
        for (const line of rawTel.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          telemetry.totalEvents++;
          telemetry.bySkill[ev.skill] = (telemetry.bySkill[ev.skill] || 0) + 1;
          const anoms = Array.isArray(ev.anomalies) ? ev.anomalies : [];
          if (anoms.includes('query_miss')) {
            telemetry.queryMisses.push({ timestamp: ev.timestamp, query: ev.query, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('fallback_used')) {
            telemetry.fallbacksUsed.push({ timestamp: ev.timestamp, query: ev.query, matchTiers: ev.matchTiers });
          }
          if (anoms.includes('context_bloat')) {
            telemetry.contextBloats.push({ timestamp: ev.timestamp, query: ev.query, outputBytes: ev.outputBytes });
          }
          if (anoms.includes('slow_exec')) {
            telemetry.slowRuns.push({ timestamp: ev.timestamp, skill: ev.skill, durationMs: ev.durationMs });
          }
        }
      }
    } catch (e) {}
  }

  const conversation = {
    conversationId: targetConvId,
    found: false,
    stepCount: 0,
    userTurnCount: 0,
    durationMinutes: 0,
    tokens: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    gateCompliance: {
      sessionStartLint: false,
      preWorkQueries: 0,
      conceptCitations: 0,
      preCompletionMaintain: false,
      scorePercent: 0
    },
    friction: {
      queryMisses: [],
      contextBloat: [],
      slowCommands: [],
      toolErrors: {
        total: 0,
        editFileTargetNotFound: 0,
        fileDoesNotExist: 0,
        other: 0
      }
    }
  };

  if (targetConvId) {
    const transcriptPath = path.join(brainDir, targetConvId, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(transcriptPath)) {
      conversation.found = true;
      const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/).filter(Boolean);
      let firstTimeMs = null;
      let lastTimeMs = null;

      for (const line of lines) {
        let step;
        try { step = JSON.parse(line); } catch (e) { continue; }
        conversation.stepCount++;
        if (step.created_at) {
          const ms = new Date(step.created_at).getTime();
          if (!isNaN(ms)) {
            if (firstTimeMs === null || ms < firstTimeMs) firstTimeMs = ms;
            if (lastTimeMs === null || ms > lastTimeMs) lastTimeMs = ms;
          }
        }
        if (step.type === 'USER_INPUT') {
          conversation.userTurnCount++;
        }
        if (step.type === 'PLANNER_RESPONSE') {
          conversation.tokens.inputTokens += Number(step.input_tokens || 0);
          conversation.tokens.cacheReadTokens += Number(step.cache_read_tokens || 0);
          conversation.tokens.outputTokens += Number(step.output_tokens || 0);
          const content = String(step.content || '');
          if (/OKF Check|OKF Citations|docs\/okf\/|\/okf\/concepts\//i.test(content)) {
            conversation.gateCompliance.conceptCitations++;
          }
          if (Array.isArray(step.tool_calls)) {
            for (const tc of step.tool_calls) {
              const tcArgs = (tc && tc.args) || {};
              if (tc && tc.name === 'read_file' && tcArgs.Path && /(?:^|[\/\\])okf[\/\\]index\.md["']*$/i.test(String(tcArgs.Path))) {
                conversation.gateCompliance.preWorkQueries++;
              }
              const cmd = tcArgs.CommandLine ? String(tcArgs.CommandLine) : '';
              if (/lint\.js\b/.test(cmd) && /--drift\b/.test(cmd)) {
                conversation.gateCompliance.sessionStartLint = true;
              }
              const qMatches = cmd.match(/query\.js\b/g);
              if (qMatches) {
                conversation.gateCompliance.preWorkQueries += qMatches.length;
              }
              if (/maintain\.js\b/.test(cmd)) {
                conversation.gateCompliance.preCompletionMaintain = true;
              }
            }
          }
        }

        const stepContent = String(step.content || '');
        const isReadFileOutput = /\n(?:Showing lines \d+-\d+ of \d+|Partial read \(lines \d+-\d+ of \d+\))\r?\n/.test(stepContent);
        if (!isReadFileOutput) {
          const missFileMatch = stepContent.match(/^No matching OKF concepts found for file:\s*([^\r\n]+)$/m);
          if (missFileMatch && !/[$`*?<>|();]/.test(missFileMatch[1])) {
            conversation.friction.queryMisses.push({
              step: step.step_index,
              missedTarget: missFileMatch[1].trim()
            });
          } else if (/^No matching OKF concepts found\.$/m.test(stepContent)) {
            conversation.friction.queryMisses.push({
              step: step.step_index,
              missedTarget: '(search query)'
            });
          }

          if (stepContent.includes('output was truncated due to being too long')) {
            const uriMatch = stepContent.match(/file:\/\/\/[^\s)"']+/);
            if (uriMatch) {
              const cleanedUri = uriMatch[0].replace(/\.$/, '');
              const localOutPath = fileUriToPath(cleanedUri);
              const belongsToConv = !targetConvId || localOutPath.toLowerCase().includes(String(targetConvId).toLowerCase());
              if (belongsToConv && fs.existsSync(localOutPath)) {
                try {
                  const stat = fs.statSync(localOutPath);
                  const head = fs.readFileSync(localOutPath, 'utf8').slice(0, 2048);
                  if (head.includes('OKF CONTEXT BLOCK') && stat.size > 40000) {
                    conversation.friction.contextBloat.push({
                      step: step.step_index,
                      bytes: stat.size,
                      file: localOutPath
                    });
                  }
                } catch (e) {}
              }
            }
          }
        }

        if (stepContent.includes('Tool is running as a background task')) {
          const descMatch = stepContent.match(/Task Description:\s*([^\r\n]+)/);
          if (descMatch && /okf-(?:query|maintain|lint|prune|visualize|wayfinder)|(?:query|maintain|lint)\.js/i.test(descMatch[1])) {
            conversation.friction.slowCommands.push({
              step: step.step_index,
              command: descMatch[1].trim(),
              backgrounded: true
            });
          }
        }

        if (step.status === 'ERROR') {
          conversation.friction.toolErrors.total++;
          if (stepContent.includes('target content not found in the file')) {
            conversation.friction.toolErrors.editFileTargetNotFound++;
          } else if (stepContent.includes('file does not exist')) {
            conversation.friction.toolErrors.fileDoesNotExist++;
          } else {
            conversation.friction.toolErrors.other++;
          }
        }
      }

      if (firstTimeMs !== null && lastTimeMs !== null && lastTimeMs >= firstTimeMs) {
        conversation.durationMinutes = Math.round(((lastTimeMs - firstTimeMs) / 60000) * 10) / 10;
      }

      const gatesPassed =
        (conversation.gateCompliance.sessionStartLint ? 1 : 0) +
        (conversation.gateCompliance.preWorkQueries > 0 ? 1 : 0) +
        (conversation.gateCompliance.conceptCitations > 0 ? 1 : 0) +
        (conversation.gateCompliance.preCompletionMaintain ? 1 : 0);
      conversation.gateCompliance.scorePercent = Math.round((gatesPassed / 4) * 100);
    }
  }

  const recommendations = [];
  if (conversation.friction.queryMisses.length > 0 || telemetry.queryMisses.length > 0) {
    const targets = [
      ...conversation.friction.queryMisses.map(m => m.missedTarget),
      ...telemetry.queryMisses.map(m => m.query)
    ].filter(Boolean);
    const uniqueTargets = Array.from(new Set(targets)).slice(0, 5);
    recommendations.push({
      priority: 'HIGH',
      category: 'concept-coverage',
      message: `Bind missed files or add secondary sources: in docs/okf/ concepts for queried paths (${uniqueTargets.join(', ')}).`
    });
  }
  if (conversation.friction.contextBloat.length > 0 || telemetry.contextBloats.length > 0) {
    recommendations.push({
      priority: 'HIGH',
      category: 'context-budget',
      message: 'Large query output caused context truncation (>40KB). Split oversized concepts or narrow resource/sources bindings.'
    });
  }
  if (conversation.friction.slowCommands.length > 0 || telemetry.slowRuns.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'performance',
      message: 'OKF CLI command exceeded wait threshold or backgrounded. Ensure git commit batching is active or increase WaitMsBeforeAsync.'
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
    recommendations.push({
      priority: 'HIGH',
      category: 'gate-compliance',
      message: `OKF Steering Gate compliance was ${conversation.gateCompliance.scorePercent}%. Ensure session-start lint, pre-work query, concept citations, and pre-completion maintain run in every task.`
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
    telemetry,
    recommendations
  };
}

  return {
    ROOT_HYGIENE_FILES,
    isRootHygieneQueryTarget,
    checkSessionAnomaliesForNudge,
    fileUriToPath,
    evaluateSkillsPerformance
  };
}

module.exports = { createTelemetryNudge };
