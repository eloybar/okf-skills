'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  isSyntheticUserTurn,
  getRecordTimestampMs,
  filterRawLinesAfterReset
} = require('./transcript-helpers.js');

function isMetaLearnTranscript(rawLines) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return true;
  let userInputCount = 0;
  let firstUserRequest = '';
  for (const line of rawLines) {
    if (!line.includes('USER_INPUT') && !line.includes('"user"')) continue;
    try {
      const r = JSON.parse(line);
      if (r.type === 'USER_INPUT') {
        const m = String(r.content || '').match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
        const txt = (m ? m[1] : String(r.content || '')).trim();
        if (!isSyntheticUserTurn(txt)) {
          userInputCount++;
          if (userInputCount === 1) firstUserRequest = txt;
          if (userInputCount > 1) return false;
        }
      } else if (r.type === 'user' && !r.isMeta && !r.isSidechain && !r.isCompactSummary && r.message) {
        const c = r.message.content;
        if (Array.isArray(c) && c.some(b => b && b.type === 'tool_result')) continue;
        const txt = typeof c === 'string' ? c.trim() : (Array.isArray(c) ? c.map(b => (b && b.text) || '').join('\n').trim() : '');
        if (!isSyntheticUserTurn(txt)) {
          userInputCount++;
          if (userInputCount === 1) firstUserRequest = txt;
          if (userInputCount > 1) return false;
        }
      }
    } catch (e) {}
  }
  return (
    userInputCount === 1 &&
    (
      /^\/okf-learn\b/i.test(firstUserRequest) ||
      /<command-name\b[^>]*>\s*\/?okf-learn\s*<\/command-name\b[^>]*>/i.test(firstUserRequest)
    )
  );
}

function summarizeCandidateLines(rawLines, allRawLines = null) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return {
      stepCount: 0,
      minSteps: 6,
      hasCompletedReply: false,
      isSubagent: false,
      lastConversationTsMs: null,
      lastTimestampMs: null
    };
  }
  let isClaude = false;
  let claudeSteps = 0;
  let agySteps = 0;
  let hasCompletedReply = false;
  let lastConversationTsMs = null;
  let lastTimestampMs = null;
  for (const line of rawLines) {
    try {
      const r = JSON.parse(line);
      if (!r || typeof r !== 'object') continue;
      const tsMs = getRecordTimestampMs(r);
      if (tsMs !== null && (lastTimestampMs === null || tsMs > lastTimestampMs)) {
        lastTimestampMs = tsMs;
      }
      if (r.step_index !== undefined || r.type === 'USER_INPUT' || r.type === 'PLANNER_RESPONSE' || r.type === 'SYSTEM_MESSAGE') {
        agySteps++;
        if (tsMs !== null && (lastConversationTsMs === null || tsMs > lastConversationTsMs)) {
          lastConversationTsMs = tsMs;
        }
        if (r.type === 'PLANNER_RESPONSE' && String(r.content || '').trim().length > 0) {
          hasCompletedReply = true;
        }
      } else {
        if (
          r.sessionId !== undefined ||
          r.type === 'user' ||
          r.type === 'assistant' ||
          r.type === 'file-history-snapshot' ||
          r.type === 'permission-mode'
        ) {
          isClaude = true;
        }
        if (r.type === 'user' || r.type === 'assistant') {
          claudeSteps++;
          if (tsMs !== null && (lastConversationTsMs === null || tsMs > lastConversationTsMs)) {
            lastConversationTsMs = tsMs;
          }
          if (r.type === 'assistant' && r.message && Array.isArray(r.message.content)) {
            if (r.message.content.some(b => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0)) {
              hasCompletedReply = true;
            }
          }
        }
      }
    } catch (e) {}
  }
  const isPureClaude = isClaude && agySteps === 0;
  let isSubagent = false;
  if (!isPureClaude) {
    const fullScanLines = Array.isArray(allRawLines) && allRawLines.length > 0 ? allRawLines : rawLines;
    let agyUserInputs = 0;
    let agySystemMessages = 0;
    for (const line of fullScanLines) {
      if (line.includes('"USER_INPUT"')) agyUserInputs++;
      else if (line.includes('"SYSTEM_MESSAGE"')) agySystemMessages++;
    }
    if (agyUserInputs === 0 && agySystemMessages > 0) {
      isSubagent = true;
    }
  }
  return {
    stepCount: isPureClaude ? claudeSteps : rawLines.length,
    minSteps: isPureClaude ? 3 : 6,
    hasCompletedReply,
    isSubagent,
    lastConversationTsMs,
    lastTimestampMs
  };
}

function normalizeWorkspaceForMatch(p) {
  if (!p || typeof p !== 'string') return '';
  return p.replace(/\\+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function matchesWorkspaceFilter(candidateWorkspace, targetWorkspace) {
  const target = normalizeWorkspaceForMatch(targetWorkspace);
  if (!target) return true;
  const cand = normalizeWorkspaceForMatch(candidateWorkspace);
  if (!cand) return false;
  return cand === target || cand.startsWith(target + '/') || target.startsWith(cand + '/');
}

function createTranscriptDiscovery({ preInferWorkspaceFromRecords }) {
  function inferCandidateWorkspaceQuick(rawLines) {
    if (!Array.isArray(rawLines) || rawLines.length === 0) return null;
    const parsed = [];
    const limit = Math.min(rawLines.length, 60);
    for (let i = 0; i < limit; i++) {
      try {
        parsed.push(JSON.parse(rawLines[i]));
      } catch (e) {}
    }
    return preInferWorkspaceFromRecords(parsed);
  }

  function scanTranscriptDirectory(rootDir, excludeConvId, seenPaths, candidates, resetAtMs = null) {
    if (!rootDir || !fs.existsSync(rootDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    function pushCandidateFile(id, filePath) {
      if (excludeConvId && id === excludeConvId) return;
      const normKey = path.resolve(filePath).toLowerCase();
      if (seenPaths.has(normKey)) return;
      seenPaths.add(normKey);
      try {
        const mtimeMs = fs.statSync(filePath).mtimeMs;
        if (resetAtMs && mtimeMs <= resetAtMs) return;
        const rawLines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
        const effectiveLines = filterRawLinesAfterReset(rawLines, resetAtMs);
        if (resetAtMs && effectiveLines.length === 0) return;
        const summary = summarizeCandidateLines(effectiveLines, rawLines);
        if (summary.isSubagent || (resetAtMs && summary.stepCount === 0)) return;
        const isMeta = isMetaLearnTranscript(effectiveLines);
        const lastActivityMs = summary.lastConversationTsMs || summary.lastTimestampMs || mtimeMs;
        const inferredWorkspace = inferCandidateWorkspaceQuick(effectiveLines) || inferCandidateWorkspaceQuick(rawLines);
        candidates.push({
          id,
          tPath: filePath,
          mtimeMs,
          lastActivityMs,
          inferredWorkspace,
          stepCount: summary.stepCount,
          isMetaLearn: isMeta,
          isSubstantive: summary.stepCount >= summary.minSteps && summary.hasCompletedReply && !isMeta
        });
      } catch (e) {}
    }

    for (const entry of entries) {
      const fullEntryPath = path.join(rootDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const id = path.basename(entry.name, '.jsonl');
        pushCandidateFile(id, fullEntryPath);
      } else if (entry.isDirectory()) {
        if (excludeConvId && entry.name === excludeConvId) continue;
        // 1. Antigravity layout: <brainDir>/<convId>/.system_generated/logs/transcript.jsonl
        const agyPath = path.join(fullEntryPath, '.system_generated', 'logs', 'transcript.jsonl');
        if (fs.existsSync(agyPath)) {
          pushCandidateFile(entry.name, agyPath);
          continue;
        }
        // 2. Claude Code layout: <dir>/<project-slug>/<session-id>.jsonl (or <dir>/projects/<project-slug>/<session-id>.jsonl)
        try {
          for (const sub of fs.readdirSync(fullEntryPath, { withFileTypes: true })) {
            const subPath = path.join(fullEntryPath, sub.name);
            if (sub.isFile() && sub.name.endsWith('.jsonl')) {
              const id = path.basename(sub.name, '.jsonl');
              pushCandidateFile(id, subPath);
            } else if (sub.isDirectory() && entry.name === 'projects') {
              for (const leaf of fs.readdirSync(subPath, { withFileTypes: true })) {
                if (!leaf.isFile() || !leaf.name.endsWith('.jsonl')) continue;
                const id = path.basename(leaf.name, '.jsonl');
                pushCandidateFile(id, path.join(subPath, leaf.name));
              }
            }
          }
        } catch (e) {}
      }
    }
  }

  function discoverTranscriptCandidates(options = {}) {
    const explicitBrainDir = options.brainDir || process.env.OKF_BRAIN_DIR || null;
    const excludeConvId = options.excludeConversationId || process.env.OKF_CURRENT_CONVERSATION_ID || null;
    const resetAtMs = options.resetAtMs || null;
    const candidates = [];
    const seenPaths = new Set();

    if (explicitBrainDir) {
      scanTranscriptDirectory(explicitBrainDir, excludeConvId, seenPaths, candidates, resetAtMs);
    } else {
      const home = os.homedir();
      const defaultAgyDir = path.join(home, '.gemini', 'antigravity-cli', 'brain');
      scanTranscriptDirectory(defaultAgyDir, excludeConvId, seenPaths, candidates, resetAtMs);

      const claudeProjectDirs = [];
      if (process.env.CLAUDE_CONFIG_DIR) {
        claudeProjectDirs.push(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects'));
      }
      claudeProjectDirs.push(path.join(home, '.claude', 'projects'));
      try {
        for (const d of fs.readdirSync(home, { withFileTypes: true })) {
          if (d.isDirectory() && d.name.startsWith('.claude-')) {
            claudeProjectDirs.push(path.join(home, d.name, 'projects'));
          }
        }
      } catch (e) {}
      for (const cDir of claudeProjectDirs) {
        scanTranscriptDirectory(cDir, excludeConvId, seenPaths, candidates, resetAtMs);
      }
    }

    const filteredCandidates = options.workspaceFilter
      ? candidates.filter(c => matchesWorkspaceFilter(c.inferredWorkspace, options.workspaceFilter))
      : candidates;
    filteredCandidates.sort((a, b) => ((b.lastActivityMs || b.mtimeMs) - (a.lastActivityMs || a.mtimeMs)) || (b.mtimeMs - a.mtimeMs));
    return filteredCandidates;
  }

  return {
    isMetaLearnTranscript,
    summarizeCandidateLines,
    inferCandidateWorkspaceQuick,
    normalizeWorkspaceForMatch,
    matchesWorkspaceFilter,
    scanTranscriptDirectory,
    discoverTranscriptCandidates
  };
}

module.exports = {
  isMetaLearnTranscript,
  summarizeCandidateLines,
  normalizeWorkspaceForMatch,
  matchesWorkspaceFilter,
  createTranscriptDiscovery
};
