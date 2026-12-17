const fs = require('fs');
const os = require('os');
const path = require('path');
const { isPureOkfShellCommand } = require('./shell-classifier.js');

function createTranscriptAnalyzer({ inferWorkspaceFromPath, getCachedBundleConcepts, isRootHygieneQueryTarget, isQueryMissResolvedInBundle }) {
function fileUriToPath(uri) {
  let cleaned = uri.replace(/^file:\/\/\/?/, '');
  try { cleaned = decodeURIComponent(cleaned); } catch (e) {}
  if (process.platform !== 'win32' && !cleaned.startsWith('/')) {
    cleaned = '/' + cleaned;
  }
  return path.normalize(cleaned);
}

function measureOkfContextBlockBytes(rawText) {
  if (!rawText || typeof rawText !== 'string') return 0;
  const startIdx = rawText.indexOf('=== OKF CONTEXT BLOCK');
  if (startIdx === -1) return 0;
  const sep = '========================================';
  const blocks = rawText.slice(startIdx).split(/(?==== OKF CONTEXT BLOCK)/);
  let maxBlockBytes = 0;
  for (const blk of blocks) {
    if (!blk.startsWith('=== OKF CONTEXT BLOCK')) continue;
    const lastSepIdx = blk.lastIndexOf(sep);
    const slice = lastSepIdx !== -1 ? blk.slice(0, lastSepIdx + sep.length) : blk;
    const bytes = Buffer.byteLength(slice, 'utf8');
    if (bytes > maxBlockBytes) maxBlockBytes = bytes;
  }
  return maxBlockBytes;
}

function isSyntheticUserTurn(rawText) {
  if (!rawText || typeof rawText !== 'string') return true;
  if (/^\s*Base directory for this skill:/i.test(rawText)) return true;
  if (/^\s*This session is being continued from a previous conversation that ran out of context\b/i.test(rawText)) return true;
  if (/^\s*\[Request interrupted by user\b/i.test(rawText)) return true;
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
  const normalized = trimmed
    .replace(/\b(?:i|we|they)\s+(?:(?:still|just|really|actually|even)\s+)?don't(?:\s+(?:have|know|think|see|remember|need|mind|care|just)\b|(?=[.!?,;\r\n]|$))/gi, ' ')
    .replace(/\bdon't\s+have\s+(?:it|that|them|the\s+\w+|any|access)\b/gi, ' ')
    .replace(/\bdon't\s+(?:seem|appear)\s+to\b/gi, ' ')
    .replace(/\bit\s+should\s+be\s+something\b/gi, ' ')
    .replace(/\bshould\s+be\s+able\s+to\b/gi, ' ')
    .replace(/\bwhich\s+(?:\w+\s+){1,4}should\s+be\b/gi, ' ')
    .replace(/\bwhy\s+(?:is|are|was|were|does|do)\b[^.!?\r\n]*?\binstead\s+of\b/gi, ' ')
    .replace(/(?:^|\r?\n)\s*\d+[.)]\s*(?:yes|no)\b[,.]?/gi, ' ');
  return /(?:^|[.!?]\s+)no(?:,|\s+(?:that|this|it|we|you|do|don't|please|not|actually|wait)\b)|\b(no\s+longer\b|instead\b|don't\b|wrong\b|not working\b|still broken\b|should be\b|why did you\b|why\s+(?:was\s+(?:it|that|this)\s+missed|did\s+(?:you|we)\s+miss)\b)/i.test(normalized);
}

function extractSearchQueryFromCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return null;
  const m = cmd.match(/query\.js\b[^\r\n;&|]*?--search\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)"']+))/i);
  if (!m) return null;
  const q = (m[1] || m[2] || m[3] || '').trim();
  if (!q || q.startsWith('$')) return null;
  return q;
}

function collectWorkspaceConceptHints(workspaceDir) {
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
}

function preInferWorkspaceFromRecords(parsedRecords) {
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
}

function hasConceptCitation(text, bundleHints = null) {
  if (!text || typeof text !== 'string') return false;
  if (
    /OKF Check|OKF Citations|\[Concept:\s*[^\]]+\]|docs[\/\\]okf[\/\\]|[`"'](?:[^`"'\r\n]*[\/\\])?okf[\/\\][`"']|(?:^|[\s\/\\(`"'])okf[\/\\](?!log\.md\b|SKILL\.md\b)[a-z0-9_.-]+(?:[\/\\][a-z0-9_.-]+)*\.md\b/i.test(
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

function analyzeSingleTranscript(transcriptPath, convId, options = {}) {
  const resetAtMs = options.resetAtMs || null;
  const conversation = {
    conversationId: convId,
    found: false,
    transcriptFormat: null,
    warning: null,
    inferredWorkspace: null,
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
      truncatedQueries: [],
      slowCommands: [],
      toolErrors: {
        total: 0,
        editFileTargetNotFound: 0,
        fileDoesNotExist: 0,
        other: 0
      }
    }
  };
  const userCorrections = [];

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    if (convId) {
      conversation.warning = `Transcript file not found for conversation '${convId}'.`;
    }
    return { conversation, userCorrections };
  }

  conversation.found = true;
  const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const parsedRecords = [];
  for (const line of lines) {
    try {
      parsedRecords.push(JSON.parse(line));
    } catch (e) {}
  }

  const format = detectTranscriptFormat(parsedRecords);
  conversation.transcriptFormat = format;
  if (format === 'unrecognized' || format === 'empty') {
    conversation.warning = `Transcript at '${transcriptPath}' has ${format} schema (${parsedRecords.length} valid JSON line(s)).`;
    return { conversation, userCorrections };
  }

  let firstTimeMs = null;
  let lastTimeMs = null;
  let hasFileModifications = false;
  let recordsToAnalyze = parsedRecords;
  let preSessionQueries = 0;
  let preSessionCitations = 0;
  const initialWorkspace = preInferWorkspaceFromRecords(parsedRecords) || options.workspaceRoot || null;
  const bundleHints = collectWorkspaceConceptHints(initialWorkspace);

  if (resetAtMs) {
    const postRecords = [];
    const preRecords = [];
    let hasAnyTimestamp = false;
    for (const r of parsedRecords) {
      const ms = getRecordTimestampMs(r);
      if (ms !== null) hasAnyTimestamp = true;
      if (ms !== null && ms > resetAtMs) {
        postRecords.push(r);
      } else {
        preRecords.push(r);
      }
    }
    if (postRecords.length > 0) {
      recordsToAnalyze = postRecords;
      for (const pr of preRecords) {
        if (!conversation.inferredWorkspace && pr.cwd && typeof pr.cwd === 'string') {
          conversation.inferredWorkspace = pr.cwd.replace(/\\+/g, '/');
        }
        if (
          !conversation.inferredWorkspace &&
          pr.type === 'attachment' &&
          pr.attachment &&
          pr.attachment.snapshot &&
          typeof pr.attachment.snapshot.workingDirectory === 'string'
        ) {
          conversation.inferredWorkspace = pr.attachment.snapshot.workingDirectory.replace(/\\+/g, '/');
        }
        if (pr.type === 'assistant' && pr.message && Array.isArray(pr.message.content)) {
          for (const b of pr.message.content) {
            if (!b) continue;
            if (b.type === 'text' && typeof b.text === 'string' && hasConceptCitation(b.text, bundleHints)) {
              preSessionCitations++;
            }
            if (b.type !== 'tool_use') continue;
            const inp = (b.input && typeof b.input === 'object') ? b.input : {};
            const fp = inp.file_path || inp.path || inp.Path || '';
            if (!conversation.inferredWorkspace && fp) {
              const inf = inferWorkspaceFromPath(fp);
              if (inf) conversation.inferredWorkspace = inf;
            }
            if (/^(?:Read|read_file)$/i.test(String(b.name || '')) && isOkfBundleReadPath(fp)) {
              preSessionQueries++;
            }
            const cmd = String(inp.command || inp.CommandLine || '');
            if (/lint\.js\b/.test(cmd) && /--drift\b/.test(cmd)) {
              conversation.gateCompliance.sessionStartLint = true;
            }
            preSessionQueries += countCommandPreWorkQueries(cmd);
          }
        } else if (pr.type === 'PLANNER_RESPONSE') {
          if (hasConceptCitation(String(pr.content || ''), bundleHints)) {
            preSessionCitations++;
          }
          if (Array.isArray(pr.tool_calls)) {
            for (const tc of pr.tool_calls) {
              const tcArgs = (tc && tc.args) || {};
              if (!conversation.inferredWorkspace && tcArgs.Path) {
                const inf = inferWorkspaceFromPath(tcArgs.Path);
                if (inf) conversation.inferredWorkspace = inf;
              }
              if (tc && tc.name === 'read_file' && isOkfBundleReadPath(tcArgs.Path)) {
                preSessionQueries++;
              }
              const cmd = tcArgs.CommandLine ? String(tcArgs.CommandLine) : '';
              if (/lint\.js\b/.test(cmd) && /--drift\b/.test(cmd)) {
                conversation.gateCompliance.sessionStartLint = true;
              }
              preSessionQueries += countCommandPreWorkQueries(cmd);
            }
          }
        }
      }
    } else if (hasAnyTimestamp) {
      recordsToAnalyze = [];
    } else {
      let mtimeAfterReset = false;
      try {
        mtimeAfterReset = fs.statSync(transcriptPath).mtimeMs > resetAtMs;
      } catch (e) {}
      if (!mtimeAfterReset) {
        recordsToAnalyze = [];
      }
    }
  }

  if (format === 'claude-code') {
    const seenAssistantMsgIds = new Set();
    const citedAssistantMsgIds = new Set();
    const toolUseById = new Map();

    for (let idx = 0; idx < recordsToAnalyze.length; idx++) {
      const rec = recordsToAnalyze[idx];
      const stepNum = idx + 1;
      if (rec.type === 'user' || rec.type === 'assistant') {
        conversation.stepCount++;
      }

      const tsRaw = rec.timestamp || rec.created_at || (rec.snapshot && rec.snapshot.timestamp);
      if (tsRaw) {
        const ms = new Date(tsRaw).getTime();
        if (!isNaN(ms)) {
          if (firstTimeMs === null || ms < firstTimeMs) firstTimeMs = ms;
          if (lastTimeMs === null || ms > lastTimeMs) lastTimeMs = ms;
        }
      }

      if (!conversation.inferredWorkspace && rec.cwd && typeof rec.cwd === 'string') {
        conversation.inferredWorkspace = rec.cwd.replace(/\\+/g, '/');
      }
      if (
        !conversation.inferredWorkspace &&
        rec.type === 'attachment' &&
        rec.attachment &&
        rec.attachment.snapshot &&
        typeof rec.attachment.snapshot.workingDirectory === 'string'
      ) {
        conversation.inferredWorkspace = rec.attachment.snapshot.workingDirectory.replace(/\\+/g, '/');
      }

      if (rec.type === 'assistant' && rec.message && typeof rec.message === 'object') {
        const msg = rec.message;
        const msgKey = msg.id || `line_${stepNum}`;
        if (msg.usage && typeof msg.usage === 'object' && !seenAssistantMsgIds.has(msgKey)) {
          seenAssistantMsgIds.add(msgKey);
          conversation.tokens.inputTokens +=
            Number(msg.usage.input_tokens || 0) + Number(msg.usage.cache_creation_input_tokens || 0);
          conversation.tokens.cacheReadTokens += Number(msg.usage.cache_read_input_tokens || 0);
          conversation.tokens.outputTokens += Number(msg.usage.output_tokens || 0);
        }

        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const block of blocks) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && typeof block.text === 'string') {
            if (!citedAssistantMsgIds.has(msgKey) && hasConceptCitation(block.text, bundleHints)) {
              citedAssistantMsgIds.add(msgKey);
              conversation.gateCompliance.conceptCitations++;
            }
          } else if (block.type === 'tool_use') {
            const toolName = String(block.name || '');
            const input = (block.input && typeof block.input === 'object') ? block.input : {};
            if (block.id) {
              toolUseById.set(block.id, { name: toolName, input });
            }
            if (/^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|write_file)$/i.test(toolName)) {
              hasFileModifications = true;
            }
            const filePath = input.file_path || input.path || input.Path || '';
            if (filePath && typeof filePath === 'string') {
              if (!conversation.inferredWorkspace) {
                const inferred = inferWorkspaceFromPath(filePath);
                if (inferred) conversation.inferredWorkspace = inferred;
              }
              if (/^(?:Read|read_file)$/i.test(toolName) && isOkfBundleReadPath(filePath)) {
                conversation.gateCompliance.preWorkQueries++;
              }
            }
            if (/^(?:Bash|bash|run_command|PowerShell|powershell|pwsh)$/i.test(toolName)) {
              const cmd = String(input.command || input.CommandLine || '');
              if (/lint\.js\b/.test(cmd) && /--drift\b/.test(cmd)) {
                conversation.gateCompliance.sessionStartLint = true;
              }
              conversation.gateCompliance.preWorkQueries += countCommandPreWorkQueries(cmd);
              if (/maintain\.js\b/.test(cmd)) {
                conversation.gateCompliance.preCompletionMaintain = true;
                hasFileModifications = true;
              }
              if (/\b(?:prune|upgrade)\.js\b|\blearn\.js\b[^\r\n]*--bind\b|\bgit\s+(?:commit|merge|cherry-pick|revert)\b|\bsed\s+-i\b|\btee\s+|\bSet-Content\b|\bOut-File\b|\bAdd-Content\b/i.test(cmd)) {
                hasFileModifications = true;
              }
            }
          }
        }
      } else if (rec.type === 'user' && rec.message && typeof rec.message === 'object') {
        const msg = rec.message;
        const blocks = Array.isArray(msg.content) ? msg.content : null;
        const toolResults = blocks ? blocks.filter(b => b && b.type === 'tool_result') : [];

        if (toolResults.length > 0) {
          for (const tr of toolResults) {
            const origin = tr.tool_use_id ? toolUseById.get(tr.tool_use_id) : null;
            const isReadTool = origin && /^(?:Read|read_file)$/i.test(origin.name);
            const originCmd = origin && origin.input ? String(origin.input.command || origin.input.CommandLine || '') : '';
            const toolText = extractClaudeToolResultText(tr.content, rec.toolUseResult);

            if (!isReadTool && toolText) {
              const hasMatchedConcepts = toolText.includes('OKF CONTEXT BLOCK') || /^\[Concept:/m.test(toolText);
              const missFileMatch = toolText.match(/^No matching OKF concepts found for file:\s*([^\r\n]+)$/m);
              const missSearchMatch = toolText.match(/^No matching OKF concepts found for search:\s*([^\r\n]+)$/m);
              if (missFileMatch && !/[$`*?<>|();]/.test(missFileMatch[1])) {
                conversation.friction.queryMisses.push({
                  step: stepNum,
                  mode: 'file',
                  missedTarget: missFileMatch[1].trim()
                });
              } else if (missSearchMatch && !hasMatchedConcepts) {
                conversation.friction.queryMisses.push({
                  step: stepNum,
                  mode: 'search',
                  missedTarget: missSearchMatch[1].trim()
                });
              } else if (/^No matching OKF concepts found\.$/m.test(toolText) && !hasMatchedConcepts) {
                const extractedSearch = extractSearchQueryFromCommand(originCmd);
                conversation.friction.queryMisses.push({
                  step: stepNum,
                  mode: 'search',
                  missedTarget: extractedSearch || '(search query)'
                });
              }

              const outBytes = measureOkfContextBlockBytes(toolText);
              if (outBytes > 40000) {
                conversation.friction.contextBloat.push({
                  step: stepNum,
                  bytes: outBytes,
                  file: transcriptPath
                });
              }
            }

            if (tr.is_error === true && !/^The user doesn't want to proceed with this tool use\b/i.test(toolText.trim())) {
              conversation.friction.toolErrors.total++;
              if (/target content not found|String to replace not found|old_string not found/i.test(toolText)) {
                conversation.friction.toolErrors.editFileTargetNotFound++;
              } else if (/file does not exist|ENOENT/i.test(toolText)) {
                conversation.friction.toolErrors.fileDoesNotExist++;
              } else {
                conversation.friction.toolErrors.other++;
              }
            }
          }
        } else if (!rec.isMeta && !rec.isSidechain && !rec.isCompactSummary) {
          let rawUserText = '';
          if (typeof msg.content === 'string') {
            rawUserText = msg.content;
          } else if (blocks) {
            rawUserText = blocks
              .filter(b => b && b.type === 'text' && typeof b.text === 'string')
              .map(b => b.text)
              .join('\n');
          }
          if (!isSyntheticUserTurn(rawUserText)) {
            const hasSlashCmd = /<command-name\b[^>]*>[\s\S]*?<\/command-name>/i.test(rawUserText);
            const cleanedText = sanitizeUserTurnText(rawUserText);
            if (cleanedText || hasSlashCmd) {
              conversation.userTurnCount++;
            }
            if (isUserCorrectionTurn(cleanedText)) {
              userCorrections.push({
                step: stepNum,
                excerpt: cleanedText.slice(0, 240)
              });
            }
          }
        }
      }
    }
  } else {
    let lastSearchCmd = '';
    for (const step of recordsToAnalyze) {
      conversation.stepCount++;
      if (step.created_at) {
        const ms = new Date(step.created_at).getTime();
        if (!isNaN(ms)) {
          if (firstTimeMs === null || ms < firstTimeMs) firstTimeMs = ms;
          if (lastTimeMs === null || ms > lastTimeMs) lastTimeMs = ms;
        }
      }
      if (step.type === 'USER_INPUT') {
        const rawReqMatch = String(step.content || '').match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
        const rawUserText = (rawReqMatch ? rawReqMatch[1] : String(step.content || '')).trim();
        if (!isSyntheticUserTurn(rawUserText)) {
          conversation.userTurnCount++;
          const userText = sanitizeUserTurnText(rawUserText);
          if (isUserCorrectionTurn(userText)) {
            userCorrections.push({
              step: step.step_index,
              excerpt: userText.slice(0, 240)
            });
          }
        }
      }
      if (step.type === 'PLANNER_RESPONSE') {
        conversation.tokens.inputTokens += Number(step.input_tokens || 0);
        conversation.tokens.cacheReadTokens += Number(step.cache_read_tokens || 0);
        conversation.tokens.outputTokens += Number(step.output_tokens || 0);
        const content = String(step.content || '');
        if (hasConceptCitation(content, bundleHints)) {
          conversation.gateCompliance.conceptCitations++;
        }
        if (Array.isArray(step.tool_calls)) {
          for (const tc of step.tool_calls) {
            const tcArgs = (tc && tc.args) || {};
            if (tc && /^(?:edit_file|write_file|Edit|Write|MultiEdit|NotebookEdit)$/i.test(String(tc.name || ''))) {
              hasFileModifications = true;
            }
            if (tcArgs.Path && typeof tcArgs.Path === 'string') {
              if (!conversation.inferredWorkspace) {
                const inferred = inferWorkspaceFromPath(tcArgs.Path);
                if (inferred) conversation.inferredWorkspace = inferred;
              }
              if (tc.name === 'read_file' && isOkfBundleReadPath(tcArgs.Path)) {
                conversation.gateCompliance.preWorkQueries++;
              }
            }
            const cmd = tcArgs.CommandLine ? String(tcArgs.CommandLine) : '';
            if (/query\.js\b/.test(cmd) && /--search\b/.test(cmd)) {
              lastSearchCmd = cmd;
            }
            if (/lint\.js\b/.test(cmd) && /--drift\b/.test(cmd)) {
              conversation.gateCompliance.sessionStartLint = true;
            }
            conversation.gateCompliance.preWorkQueries += countCommandPreWorkQueries(cmd);
            if (/maintain\.js\b/.test(cmd)) {
              conversation.gateCompliance.preCompletionMaintain = true;
              hasFileModifications = true;
            }
            if (/\b(?:prune|upgrade)\.js\b|\blearn\.js\b[^\r\n]*--bind\b|\bgit\s+(?:commit|merge|cherry-pick|revert)\b|\bsed\s+-i\b|\bSet-Content\b|\bOut-File\b|\bAdd-Content\b/i.test(cmd)) {
              hasFileModifications = true;
            }
          }
        }
      }

      const stepContent = String(step.content || '');
      const isReadFileOutput = /\n(?:Showing lines \d+-\d+ of \d+|Partial read \(lines \d+-\d+ of \d+\))\r?\n/.test(stepContent);
      if (!isReadFileOutput) {
        const hasMatchedConcepts = stepContent.includes('OKF CONTEXT BLOCK') || /^\[Concept:/m.test(stepContent);
        const missFileMatch = stepContent.match(/^No matching OKF concepts found for file:\s*([^\r\n]+)$/m);
        const missSearchMatch = stepContent.match(/^No matching OKF concepts found for search:\s*([^\r\n]+)$/m);
        if (missFileMatch && !/[$`*?<>|();]/.test(missFileMatch[1])) {
          conversation.friction.queryMisses.push({
            step: step.step_index,
            mode: 'file',
            missedTarget: missFileMatch[1].trim()
          });
        } else if (missSearchMatch && !hasMatchedConcepts) {
          conversation.friction.queryMisses.push({
            step: step.step_index,
            mode: 'search',
            missedTarget: missSearchMatch[1].trim()
          });
        } else if (/^No matching OKF concepts found\.$/m.test(stepContent) && !hasMatchedConcepts) {
          const extractedSearch = extractSearchQueryFromCommand(lastSearchCmd);
          conversation.friction.queryMisses.push({
            step: step.step_index,
            mode: 'search',
            missedTarget: extractedSearch || '(search query)'
          });
        }

        if (stepContent.includes('output was truncated due to being too long')) {
          const uriMatch = stepContent.match(/file:\/\/\/[^\s)"']+/);
          if (uriMatch) {
            const cleanedUri = uriMatch[0].replace(/\.$/, '');
            const localOutPath = fileUriToPath(cleanedUri);
            const belongsToConv = !convId || localOutPath.toLowerCase().includes(String(convId).toLowerCase());
            if (belongsToConv && fs.existsSync(localOutPath)) {
              try {
                const stat = fs.statSync(localOutPath);
                if (stat.size > 9500) {
                  const fullOut = fs.readFileSync(localOutPath, 'utf8');
                  const contextBytes = measureOkfContextBlockBytes(fullOut);
                  if (contextBytes > 40000) {
                    conversation.friction.contextBloat.push({
                      step: step.step_index,
                      bytes: contextBytes,
                      file: localOutPath
                    });
                  } else if (contextBytes > 9500) {
                    conversation.friction.truncatedQueries.push({
                      step: step.step_index,
                      bytes: contextBytes,
                      file: localOutPath
                    });
                  }
                }
              } catch (e) {}
            }
          }
        }
      }

      if (stepContent.includes('Tool is running as a background task')) {
        const descMatch = stepContent.match(/Task Description:\s*([\s\S]*?)(?:\r?\n(?:Task logs are available at:|Log output:)|$)/);
        const rawDesc = descMatch
          ? descMatch[1].trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('; ')
          : '';
        if (rawDesc && isPureOkfShellCommand(rawDesc)) {
          conversation.friction.slowCommands.push({
            step: step.step_index,
            command: rawDesc,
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
  }

  if (firstTimeMs !== null && lastTimeMs !== null && lastTimeMs >= firstTimeMs) {
    conversation.durationMinutes = Math.round(((lastTimeMs - firstTimeMs) / 60000) * 10) / 10;
  }

  if (conversation.stepCount > 0 && !hasFileModifications) {
    conversation.gateCompliance.preCompletionMaintain = true;
    conversation.gateCompliance.sessionStartLint = true;
  }

  // If resetAtMs cut through a continued session, carry forward pre-reset grounding queries
  // and concept citations from earlier in the same session when absent in the post-reset slice.
  if (preSessionQueries > 0 || preSessionCitations > 0) {
    if (conversation.gateCompliance.preWorkQueries === 0 && preSessionQueries > 0) {
      conversation.gateCompliance.preWorkQueries = preSessionQueries;
    }
    if (conversation.gateCompliance.conceptCitations === 0 && preSessionCitations > 0) {
      conversation.gateCompliance.conceptCitations = preSessionCitations;
    }
  }

  if (conversation.friction.queryMisses.length > 0) {
    conversation.friction.queryMisses = conversation.friction.queryMisses.filter(
      m => !isQueryMissResolvedInBundle(m.mode || 'file', m.missedTarget, conversation.inferredWorkspace)
    );
  }

  const gatesPassed =
    (conversation.gateCompliance.sessionStartLint ? 1 : 0) +
    (conversation.gateCompliance.preWorkQueries > 0 ? 1 : 0) +
    (conversation.gateCompliance.conceptCitations > 0 ? 1 : 0) +
    (conversation.gateCompliance.preCompletionMaintain ? 1 : 0);
  conversation.gateCompliance.scorePercent = Math.round((gatesPassed / 4) * 100);

  return { conversation, userCorrections };
}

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
    fileUriToPath,
    measureOkfContextBlockBytes,
    isSyntheticUserTurn,
    sanitizeUserTurnText,
    isUserCorrectionTurn,
    extractSearchQueryFromCommand,
    collectWorkspaceConceptHints,
    preInferWorkspaceFromRecords,
    matchesWorkspaceFilter,
    hasConceptCitation,
    isOkfBundleReadPath,
    countCommandPreWorkQueries,
    detectTranscriptFormat,
    extractClaudeToolResultText,
    getRecordTimestampMs,
    filterRawLinesAfterReset,
    analyzeSingleTranscript,
    isMetaLearnTranscript,
    summarizeCandidateLines,
    scanTranscriptDirectory,
    discoverTranscriptCandidates
  };
}

module.exports = { createTranscriptAnalyzer };
