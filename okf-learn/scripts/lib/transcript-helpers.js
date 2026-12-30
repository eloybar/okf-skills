'use strict';

const fs = require('fs');
const path = require('path');

function fileUriToPath(uri) {
  let cleaned = uri.replace(/^file:\/\/\/?/, '');
  try { cleaned = decodeURIComponent(cleaned); } catch (e) {}
  if (process.platform !== 'win32' && !cleaned.startsWith('/')) {
    cleaned = '/' + cleaned;
  }
  return path.normalize(cleaned);
}

const OKF_CONTEXT_HEADER_RE = /^=== OKF CONTEXT BLOCK \(\d+ concept\(s\) found\) ===\r?$/gm;
const OKF_CONTEXT_SEP_RE = /^={40}\r?$/gm;

function measureOkfContextBlockBytes(rawText) {
  if (!rawText || typeof rawText !== 'string') return 0;
  OKF_CONTEXT_HEADER_RE.lastIndex = 0;
  const headerStarts = [];
  let match;
  while ((match = OKF_CONTEXT_HEADER_RE.exec(rawText)) !== null) {
    headerStarts.push(match.index);
  }
  if (headerStarts.length === 0) return 0;

  let maxBlockBytes = 0;
  for (let i = 0; i < headerStarts.length; i++) {
    const start = headerStarts[i];
    const end = i + 1 < headerStarts.length ? headerStarts[i + 1] : rawText.length;
    const blk = rawText.slice(start, end);
    OKF_CONTEXT_SEP_RE.lastIndex = 0;
    let lastSepEnd = -1;
    let sepMatch;
    while ((sepMatch = OKF_CONTEXT_SEP_RE.exec(blk)) !== null) {
      lastSepEnd = sepMatch.index + sepMatch[0].length;
    }
    const slice = lastSepEnd !== -1 ? blk.slice(0, lastSepEnd) : blk;
    const bytes = Buffer.byteLength(slice, 'utf8');
    if (bytes > maxBlockBytes) maxBlockBytes = bytes;
  }
  return maxBlockBytes;
}

function isSyntheticUserTurn(rawText) {
  if (!rawText || typeof rawText !== 'string') return true;
  if (/^\s*Base directory for this skill:/i.test(rawText)) return true;
  if (/^\s*Stop hook feedback:/i.test(rawText)) return true;
  if (/^\s*This session is being continued from a previous conversation that ran out of context\b/i.test(rawText)) return true;
  if (/^\s*\[Request interrupted by user\b/i.test(rawText)) return true;
  if (/^\s*<local-command-(?:caveat|stdout|stderr)\b/i.test(rawText)) return true;
  if (/^\s*<command-(?:name|message)\b/i.test(rawText) && /<command-name\b[^>]*>\s*\/?(?:add-dir|clear|compact|config|context|cost|doctor|export|help|login|logout|mcp|memory|model|permissions|resume|status|theme|vim)\s*<\/command-name>/i.test(rawText)) return true;
  return false;
}

function sanitizeUserTurnText(rawText) {
  if (isSyntheticUserTurn(rawText)) return '';
  return rawText
    .replace(/<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content\b[^>]*>/gi, ' ')
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>/gi, ' ')
    .replace(/<task-notification\b[^>]*>[\s\S]*?<\/task-notification\b[^>]*>/gi, ' ')
    .replace(/<local-command-caveat\b[^>]*>[\s\S]*?<\/local-command-caveat\b[^>]*>/gi, ' ')
    .replace(/<local-command-stdout\b[^>]*>[\s\S]*?<\/local-command-stdout\b[^>]*>/gi, ' ')
    .replace(/<local-command-stderr\b[^>]*>[\s\S]*?<\/local-command-stderr\b[^>]*>/gi, ' ')
    .replace(/<command-name\b[^>]*>[\s\S]*?<\/command-name\b[^>]*>/gi, ' ')
    .replace(/<command-message\b[^>]*>[\s\S]*?<\/command-message\b[^>]*>/gi, ' ')
    .replace(/<command-args\b[^>]*>[\s\S]*?<\/command-args\b[^>]*>/gi, ' ')
    .replace(/<bash-input\b[^>]*>[\s\S]*?<\/bash-input\b[^>]*>/gi, ' ')
    .replace(/<bash-stdout\b[^>]*>[\s\S]*?<\/bash-stdout\b[^>]*>/gi, ' ')
    .replace(/<bash-stderr\b[^>]*>[\s\S]*?<\/bash-stderr\b[^>]*>/gi, ' ')
    .replace(/<ide_opened_file\b[^>]*>[\s\S]*?<\/ide_opened_file\b[^>]*>/gi, ' ')
    .replace(/<ide_selection\b[^>]*>[\s\S]*?<\/ide_selection\b[^>]*>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .trim();
}

function isUserCorrectionTurn(cleanedText) {
  if (!cleanedText || typeof cleanedText !== 'string') return false;
  const trimmed = cleanedText.trim();
  if (/^\/okf-(?:wayfinder|maintain|learn|lint|query|visualize)\b/i.test(trimmed)) return false;
  if (/^\s*(?:i\s+(?:just\s+)?(?:received|got)\s+the\s+following\s+(?:message|email|report|note|ticket)|(?:the\s+following|someone|a\s+user|the\s+customer|client|field\s+tech)\s+(?:was\s+)?reported|forwarded\s+message)\s*:/i.test(trimmed)) {
    return false;
  }
  const normalized = trimmed
    .replace(/\b(?:i|we|they)\s+(?:(?:still|just|really|actually|even)\s+)?don't(?:\s+(?:have|know|think|see|remember|need|mind|care|just)\b|(?=[.!?,;\r\n]|$))/gi, ' ')
    .replace(/\bdon't\s+have\s+(?:it|that|them|the\s+\w+|any|access)\b/gi, ' ')
    .replace(/\bdon't\s+(?:seem|appear)\s+to\b/gi, ' ')
    .replace(/\bit\s+should\s+be\s+something\b/gi, ' ')
    .replace(/\bshould\s+be\s+able\s+to\b/gi, ' ')
    .replace(/\bshould\s+be\s+(?:fine|good|okay|ok|great|enough|ready)\b/gi, ' ')
    .replace(/\bdon't\s+(?:forget|worry|hesitate)\b/gi, ' ')
    .replace(/\bwhich\s+(?:\w+\s+){1,4}should\s+be\b/gi, ' ')
    .replace(/\bwhy\s+(?:is|are|was|were|does|do)\b[^.!?\r\n]*?\binstead\s+of\b/gi, ' ')
    .replace(/(?:^|\r?\n)\s*\d+[.)]\s*(?:yes|no)\b[,.]?/gi, ' ');
  return /(?:^|[.!?]\s+)(?:no(?:,|\s+(?:that|this|it|we|you|do|don't|please|not|actually|wait)\b)|(?:actually|wait|hold on),\s+(?:keep|revert|undo|use|that\s+(?:broke|still|didn't|doesn't|isn't))\b)|\b(?:no\s+longer|instead|don't|not working|still broken|should be|why did you|rather than|please\s+(?:undo|revert)|you\s+missed|that\s+broke)\b|\b(?:that(?:'s| is| was)|it(?:'s| is| was)|this(?:'s| is| was)|you(?:r|'re| are)?)\s+(?:\w+\s+)?wrong\b|\b(?:edited|picked|chose|used|updated|modified|read|checked|queried|guessed|took|hit|ran)\s+(?:the\s+)?wrong\b|\bwrong\s+(?:\w+\s+)?(?:file|concept|bundle|path|branch|commit|approach|answer|method|dir|directory|repo|repository|module|function|script|line|doc|docs)\b|\bwhy\s+(?:was\s+(?:it|that|this)\s+missed|did\s+(?:you|we)\s+miss|didn't\s+(?:you|it|this|that)|did\s+not\s+(?:you|it|this|that)|wasn't|weren't|(?:was|were)\s+(?:(?:the|this|that)\s+\w+\s+|it\s+|this\s+|that\s+){1,3}not|did\s+i\s+have\s+to)\b|\b(?:had|have)\s+to\s+(?:manually|explicitly)\s+(?:call|run|invoke|trigger|update|fix|remind)\b/i.test(normalized);
}

function isManualMaintainUserTurn(rawText) {
  if (!rawText || typeof rawText !== 'string' || isSyntheticUserTurn(rawText)) return false;
  return /<command-name\b[^>]*>\s*\/?okf-maintain\s*<\/command-name>/i.test(rawText) || /^\s*\/okf-maintain\b/i.test(rawText);
}

function extractSearchQueryFromCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return null;
  const m = cmd.match(/query\.js\b[^\r\n;&|]*?--search\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)"']+))/i);
  if (!m) return null;
  const q = (m[1] || m[2] || m[3] || '').trim();
  if (!q || q.startsWith('$')) return null;
  return q;
}

function createConceptHintCollector(getCachedBundleConcepts) {
  return function collectWorkspaceConceptHints(workspaceDir) {
    if (!workspaceDir || typeof workspaceDir !== 'string') return null;
    let candidateRoots = [];
    let currDir = path.resolve(workspaceDir);
    for (let depth = 0; depth <= 5; depth++) {
      const foundHere = [
        path.join(currDir, 'docs', 'okf'),
        path.join(currDir, 'okf')
      ].filter(p => {
        try {
          return fs.existsSync(p);
        } catch (e) {
          return false;
        }
      });
      if (foundHere.length > 0) {
        candidateRoots = foundHere;
        break;
      }
      let hasGitRoot = false;
      try {
        hasGitRoot = fs.existsSync(path.join(currDir, '.git'));
      } catch (e) {}
      if (hasGitRoot) break;
      const parentDir = path.dirname(currDir);
      if (!parentDir || parentDir === currDir) break;
      currDir = parentDir;
    }
    if (candidateRoots.length === 0) return null;

    const conceptFilenames = new Set();
    const hyphenatedSlugs = new Set();
    const reservedNames = new Set(['index.md', 'log.md', 'skill.md', 'readme.md', 'agents.md', 'claude.md', 'gemini.md']);

    for (const bRoot of candidateRoots) {
      const concepts = getCachedBundleConcepts(bRoot);
      for (const c of concepts) {
        const base = path.basename(c.file || '').toLowerCase();
        if (!base || reservedNames.has(base)) continue;
        conceptFilenames.add(base);
        const slug = base.replace(/\.md$/i, '');
        if (slug.length >= 5 && slug.includes('-')) {
          hyphenatedSlugs.add(slug);
        }
      }
    }
    if (conceptFilenames.size === 0 && hyphenatedSlugs.size === 0) return null;
    return { conceptFilenames, hyphenatedSlugs };
  };
}

function createWorkspacePreInferrer(inferWorkspaceFromPath) {
  return function preInferWorkspaceFromRecords(parsedRecords) {
    if (!Array.isArray(parsedRecords)) return null;
    for (const r of parsedRecords) {
      if (!r || typeof r !== 'object') continue;
      if (r.cwd && typeof r.cwd === 'string') {
        return r.cwd.replace(/\\+/g, '/');
      }
      if (
        r.type === 'attachment' &&
        r.attachment &&
        r.attachment.snapshot &&
        typeof r.attachment.snapshot.workingDirectory === 'string'
      ) {
        return r.attachment.snapshot.workingDirectory.replace(/\\+/g, '/');
      }
      if (r.type === 'assistant' && r.message && Array.isArray(r.message.content)) {
        for (const b of r.message.content) {
          if (b && b.type === 'tool_use' && b.input && typeof b.input === 'object') {
            const fp = b.input.file_path || b.input.path || b.input.Path || '';
            const inf = inferWorkspaceFromPath(fp);
            if (inf) return inf;
          }
        }
      } else if (r.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)) {
        for (const tc of r.tool_calls) {
          const fp = tc && tc.args && tc.args.Path;
          const inf = inferWorkspaceFromPath(fp);
          if (inf) return inf;
        }
      }
    }
    return null;
  };
}

function hasConceptCitation(text, bundleHints = null) {
  if (!text || typeof text !== 'string') return false;
  if (
    /OKF Check|OKF Citations|\[Concept:\s*[^\]]+\]|docs[\/\\]okf[\/\\](?!log\.md\b|SKILL\.md\b)|[`"'](?:[^`"'\r\n]*[\/\\]okf[\/\\]?|okf[\/\\])[`"']|(?:^|[\s\/\\(`"'])okf[\/\\](?!log\.md\b|SKILL\.md\b)[a-z0-9_.-]+(?:[\/\\][a-z0-9_.-]+)*\.md\b/i.test(
      text
    )
  ) {
    return true;
  }
  if (bundleHints) {
    const mdMatches = text.match(/[a-z0-9_.-]+\.md\b/gi);
    if (mdMatches && bundleHints.conceptFilenames && bundleHints.conceptFilenames.size > 0) {
      for (const m of mdMatches) {
        if (bundleHints.conceptFilenames.has(m.toLowerCase())) return true;
      }
    }
    if (
      bundleHints.hyphenatedSlugs &&
      bundleHints.hyphenatedSlugs.size > 0 &&
      /\b(?:okf|bundle|concepts?)\b/i.test(text)
    ) {
      const lowerText = text.toLowerCase();
      for (const slug of bundleHints.hyphenatedSlugs) {
        if (lowerText.includes(slug)) return true;
      }
    }
  }
  return false;
}

function isOkfBundleReadPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const norm = filePath.replace(/^["'\\]+|["'\\]+$/g, '').replace(/\\+/g, '/').replace(/\/+/g, '/');
  return /(?:^|\/)(?:docs\/)?okf\/(?!log\.md\b|SKILL\.md\b)[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*\.md$/i.test(norm);
}

function countCommandPreWorkQueries(cmd) {
  if (!cmd || typeof cmd !== 'string') return 0;
  let count = 0;
  const qMatches = cmd.match(/(?:query|wayfinder_taxonomy)\.js\b/g);
  if (qMatches) count += qMatches.length;
  if (
    count === 0 &&
    !/\bsed\s+-i\b|\bcat\s*>>?/.test(cmd) &&
    (
      /\b(?:cat|head|sed|grep|Get-Content)\b[^\r\n]*?(?:^|[\s"'\/\\])(?:docs\/)?okf\/(?!log\.md\b|SKILL\.md\b)[a-z0-9_./-]+\.md\b/i.test(cmd) ||
      (
        /\bcd\b[^\r\n]*?(?:^|[\s"'\/\\])(?:docs\/)?okf(?:["'\/\s;]|$)/i.test(cmd) &&
        /\b(?:cat|head|sed|grep|Get-Content)\b[^\r\n]*?\b(?!log\.md\b|SKILL\.md\b)[a-z0-9_.-]+\.md\b/i.test(cmd)
      )
    )
  ) {
    count += 1;
  }
  return count;
}

function detectTranscriptFormat(records) {
  if (!Array.isArray(records) || records.length === 0) return 'empty';
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    if (
      r.step_index !== undefined ||
      r.type === 'USER_INPUT' ||
      r.type === 'PLANNER_RESPONSE'
    ) {
      return 'antigravity';
    }
    if (
      ((r.type === 'user' || r.type === 'assistant') && r.message && typeof r.message === 'object') ||
      r.sessionId !== undefined ||
      r.type === 'file-history-snapshot' ||
      r.type === 'permission-mode'
    ) {
      return 'claude-code';
    }
  }
  return 'unrecognized';
}

function extractClaudeToolResultText(blockContent, toolUseResult) {
  const parts = [];
  if (typeof blockContent === 'string') {
    parts.push(blockContent);
  } else if (Array.isArray(blockContent)) {
    for (const item of blockContent) {
      if (typeof item === 'string') parts.push(item);
      else if (item && typeof item.text === 'string') parts.push(item.text);
    }
  }
  if (toolUseResult && typeof toolUseResult === 'object') {
    if (typeof toolUseResult.stdout === 'string' && !parts.join('\n').includes(toolUseResult.stdout)) {
      parts.push(toolUseResult.stdout);
    }
    if (typeof toolUseResult.stderr === 'string' && !parts.join('\n').includes(toolUseResult.stderr)) {
      parts.push(toolUseResult.stderr);
    }
  }
  return parts.join('\n');
}

function getRecordTimestampMs(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const raw = rec.created_at || rec.timestamp || (rec.snapshot && rec.snapshot.timestamp);
  if (!raw) return null;
  const ms = new Date(raw).getTime();
  return isNaN(ms) ? null : ms;
}

function filterRawLinesAfterReset(rawLines, resetAtMs) {
  if (!resetAtMs || !Array.isArray(rawLines) || rawLines.length === 0) return rawLines;
  const postLines = [];
  let hasAnyPost = false;
  let hasAnyTimestamp = false;
  for (const line of rawLines) {
    try {
      const r = JSON.parse(line);
      const ms = getRecordTimestampMs(r);
      if (ms !== null) hasAnyTimestamp = true;
      if (ms !== null && ms > resetAtMs) {
        hasAnyPost = true;
        postLines.push(line);
      }
    } catch (e) {}
  }
  if (hasAnyPost) return postLines;
  return hasAnyTimestamp ? [] : rawLines;
}

module.exports = {
  fileUriToPath,
  measureOkfContextBlockBytes,
  isSyntheticUserTurn,
  sanitizeUserTurnText,
  isUserCorrectionTurn,
  isManualMaintainUserTurn,
  extractSearchQueryFromCommand,
  createConceptHintCollector,
  createWorkspacePreInferrer,
  hasConceptCitation,
  isOkfBundleReadPath,
  countCommandPreWorkQueries,
  detectTranscriptFormat,
  extractClaudeToolResultText,
  getRecordTimestampMs,
  filterRawLinesAfterReset
};
