const fs = require('fs');
const path = require('path');
const { debugLog } = require('./okf-core.js');
const { isPureOkfShellCommand } = require('./shell-classifier.js');
const {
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
} = require('./transcript-helpers.js');
const { createTranscriptDiscovery } = require('./transcript-discovery.js');

function createTranscriptAnalyzer({ inferWorkspaceFromPath, getCachedBundleConcepts, isRootHygieneQueryTarget, isQueryMissResolvedInBundle }) {
  const collectWorkspaceConceptHints = createConceptHintCollector(getCachedBundleConcepts);
  const preInferWorkspaceFromRecords = createWorkspacePreInferrer(inferWorkspaceFromPath);
  const {
    isMetaLearnTranscript,
    summarizeCandidateLines,
    matchesWorkspaceFilter,
    scanTranscriptDirectory,
    discoverTranscriptCandidates
  } = createTranscriptDiscovery({ preInferWorkspaceFromRecords });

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
    firstTimestampIso: null,
    lastTimestampIso: null,
    tokens: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    efficacy: {
      readsBeforeFirstEdit: null,
      totalNonOkfReads: 0,
      filesModified: 0,
      reworkEdits: 0,
      okfContextBytes: 0,
      injectedConcepts: [],
      citedInjectedConcepts: 0,
      conceptUtilizationRate: null,
      hasOkfBundleInWorkspace: false,
      usedOkf: false,
      userCorrectionRate: 0,
      toolErrorRate: 0
    },
    gateCompliance: {
      sessionStartLint: false,
      preWorkQueries: 0,
      conceptCitations: 0,
      preCompletionMaintain: false,
      manualMaintainInvoked: false,
      scorePercent: 0
    },
    friction: {
      queryMisses: [],
      contextBloat: [],
      truncatedQueries: [],
      slowCommands: [],
      stopGateBlocks: [],
      toolErrors: {
        total: 0,
        editFileTargetNotFound: 0,
        fileDoesNotExist: 0,
        other: 0
      }
    }
  };
  const userCorrections = [];
  let hasAssistantTurn = false;

  function recordStopGateFeedback(rawText, stepNum) {
    if (!rawText || typeof rawText !== 'string') return;
    const m = rawText.match(/^\s*Stop hook feedback:\s*([\s\S]*)/i);
    if (!m || !/\[OKF Stop Gate\]/i.test(m[1])) return;
    const body = m[1];
    let kind = 'other';
    if (/Drift\/lint issues remain|okf-lint failed/i.test(body)) {
      kind = 'lint-drift';
    } else if (/operational\/troubleshooting shell commands/i.test(body)) {
      kind = 'unmaintained-ops';
    }
    conversation.friction.stopGateBlocks.push({
      step: stepNum,
      kind,
      excerpt: body.trim().replace(/\s+/g, ' ').slice(0, 200)
    });
  }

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
    } catch (e) {
      debugLog('transcript-parse-line', e);
    }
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
  let rawObservedLint = false;
  let rawObservedMaintain = false;
  let proactiveMaintainObserved = false;
  let manualMaintainInvoked = false;
  let currentTurnIsManualMaintain = false;
  const modifiedFilesSet = new Set();
  const previouslyEditedFiles = new Set();
  let lastHadError = false;
  const injectedConceptsSet = new Set();
  const assistantTextChunks = [];
  let recordsToAnalyze = parsedRecords;
  let preSessionQueries = 0;
  let preSessionCitations = 0;
  let hadPreResetHistory = false;
  const initialWorkspace = preInferWorkspaceFromRecords(parsedRecords) || options.workspaceRoot || null;
  const bundleHints = collectWorkspaceConceptHints(initialWorkspace);

  function recordInjectedFromOutput(text) {
    if (!text || !text.includes('=== OKF CONTEXT BLOCK')) return;
    const blockBytes = measureOkfContextBlockBytes(text);
    if (blockBytes <= 0) return;
    conversation.efficacy.okfContextBytes += blockBytes;
    const headerMatch = /^=== OKF CONTEXT BLOCK \(\d+ concept\(s\) found\) ===\r?$/m.exec(text);
    if (!headerMatch) return;
    const slice = text.slice(headerMatch.index);
    const fileRe = /^File:\s*([^\r\n]+)$/gm;
    let m;
    while ((m = fileRe.exec(slice)) !== null) {
      const f = m[1].trim().replace(/\\/g, '/');
      if (f && /\.md$/i.test(f)) {
        injectedConceptsSet.add(f);
      }
    }
  }

  function recordEditTarget(targetPath) {
    hasFileModifications = true;
    if (conversation.efficacy.readsBeforeFirstEdit === null) {
      conversation.efficacy.readsBeforeFirstEdit = conversation.efficacy.totalNonOkfReads;
    }
    const norm = targetPath && typeof targetPath === 'string'
      ? targetPath.replace(/\\+/g, '/').toLowerCase()
      : '';
    if (norm) {
      modifiedFilesSet.add(norm);
      if (lastHadError && previouslyEditedFiles.has(norm)) {
        conversation.efficacy.reworkEdits++;
      }
      previouslyEditedFiles.add(norm);
    }
    lastHadError = false;
  }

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
        if (
          getRecordTimestampMs(pr) !== null &&
          (
            pr.type === 'assistant' ||
            pr.type === 'PLANNER_RESPONSE' ||
            pr.type === 'USER_INPUT' ||
            (pr.type === 'user' && !pr.isMeta && !pr.isSidechain && !pr.isCompactSummary)
          )
        ) {
          hadPreResetHistory = true;
        }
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
    let prevWasLocalCommandCaveat = false;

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
        hasAssistantTurn = true;
        prevWasLocalCommandCaveat = false;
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
            assistantTextChunks.push(block.text);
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
            const filePath = input.file_path || input.path || input.Path || '';
            if (/^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|write_file)$/i.test(toolName)) {
              recordEditTarget(filePath);
            }
            if (/^(?:Read|read_file|Grep|grep|Glob|grep_search|find_by_name|list_dir)$/i.test(toolName)) {
              if (!filePath || !isOkfBundleReadPath(filePath)) {
                conversation.efficacy.totalNonOkfReads++;
              }
            }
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
                rawObservedLint = true;
              }
              conversation.gateCompliance.preWorkQueries += countCommandPreWorkQueries(cmd);
              if (/maintain\.js\b/.test(cmd)) {
                rawObservedMaintain = true;
                hasFileModifications = true;
                if (!currentTurnIsManualMaintain) {
                  proactiveMaintainObserved = true;
                  conversation.gateCompliance.preCompletionMaintain = true;
                }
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
          prevWasLocalCommandCaveat = false;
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

              recordInjectedFromOutput(toolText);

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
              lastHadError = true;
              conversation.friction.toolErrors.total++;
              if (/target content not found|String to replace not found|old_string not found/i.test(toolText)) {
                conversation.friction.toolErrors.editFileTargetNotFound++;
              } else if (/file does not exist|ENOENT/i.test(toolText)) {
                conversation.friction.toolErrors.fileDoesNotExist++;
              } else {
                conversation.friction.toolErrors.other++;
              }
            } else if (/Command exited with code [1-9]\d*/.test(toolText)) {
              lastHadError = true;
            }
          }
        } else if (rec.isMeta && !rec.isSidechain && !rec.isCompactSummary) {
          let metaText = '';
          if (typeof msg.content === 'string') {
            metaText = msg.content;
          } else if (blocks) {
            metaText = blocks
              .filter(b => b && b.type === 'text' && typeof b.text === 'string')
              .map(b => b.text)
              .join('\n');
          }
          prevWasLocalCommandCaveat = /<local-command-caveat\b/i.test(metaText);
          recordStopGateFeedback(metaText, stepNum);
        } else if (!rec.isSidechain && !rec.isCompactSummary) {
          const isAfterLocalCmdCaveat = prevWasLocalCommandCaveat;
          prevWasLocalCommandCaveat = false;
          let rawUserText = '';
          if (typeof msg.content === 'string') {
            rawUserText = msg.content;
          } else if (blocks) {
            rawUserText = blocks
              .filter(b => b && b.type === 'text' && typeof b.text === 'string')
              .map(b => b.text)
              .join('\n');
          }
          if (isAfterLocalCmdCaveat && /^\s*<command-(?:name|message)\b/i.test(rawUserText)) {
            continue;
          }
          recordStopGateFeedback(rawUserText, stepNum);
          if (!isSyntheticUserTurn(rawUserText)) {
            const hasSlashCmd = /<command-name\b[^>]*>[\s\S]*?<\/command-name>/i.test(rawUserText);
            const cleanedText = sanitizeUserTurnText(rawUserText);
            if (cleanedText || hasSlashCmd) {
              conversation.userTurnCount++;
            }
            if (isManualMaintainUserTurn(rawUserText) && hasAssistantTurn) {
              currentTurnIsManualMaintain = true;
              if (!proactiveMaintainObserved) manualMaintainInvoked = true;
            } else {
              currentTurnIsManualMaintain = false;
            }
            if ((hasAssistantTurn || conversation.userTurnCount > 1 || hadPreResetHistory) && isUserCorrectionTurn(cleanedText)) {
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
        recordStopGateFeedback(rawUserText, step.step_index);
        if (!isSyntheticUserTurn(rawUserText)) {
          conversation.userTurnCount++;
          if (isManualMaintainUserTurn(rawUserText) && hasAssistantTurn) {
            currentTurnIsManualMaintain = true;
            if (!proactiveMaintainObserved) manualMaintainInvoked = true;
          } else {
            currentTurnIsManualMaintain = false;
          }
          const userText = sanitizeUserTurnText(rawUserText);
          if ((hasAssistantTurn || conversation.userTurnCount > 1 || hadPreResetHistory) && isUserCorrectionTurn(userText)) {
            userCorrections.push({
              step: step.step_index,
              excerpt: userText.slice(0, 240)
            });
          }
        }
      }
      if (step.type === 'PLANNER_RESPONSE') {
        hasAssistantTurn = true;
        conversation.tokens.inputTokens += Number(step.input_tokens || 0);
        conversation.tokens.cacheReadTokens += Number(step.cache_read_tokens || 0);
        conversation.tokens.outputTokens += Number(step.output_tokens || 0);
        const content = String(step.content || '');
        if (content) assistantTextChunks.push(content);
        if (hasConceptCitation(content, bundleHints)) {
          conversation.gateCompliance.conceptCitations++;
        }
        if (Array.isArray(step.tool_calls)) {
          for (const tc of step.tool_calls) {
            const tcArgs = (tc && tc.args) || {};
            const tcName = String((tc && tc.name) || '');
            const tcPath = tcArgs.Path || tcArgs.file_path || tcArgs.path || tcArgs.SearchPath || tcArgs.SearchDirectory || tcArgs.DirectoryPath || '';
            if (tc && /^(?:edit_file|write_file|Edit|Write|MultiEdit|NotebookEdit)$/i.test(tcName)) {
              recordEditTarget(tcPath);
            }
            if (tc && /^(?:read_file|Read|grep_search|find_by_name|list_dir|Grep|Glob)$/i.test(tcName)) {
              if (!tcPath || !isOkfBundleReadPath(tcPath)) {
                conversation.efficacy.totalNonOkfReads++;
              }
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
              rawObservedLint = true;
            }
            conversation.gateCompliance.preWorkQueries += countCommandPreWorkQueries(cmd);
            if (/maintain\.js\b/.test(cmd)) {
              rawObservedMaintain = true;
              hasFileModifications = true;
              if (!currentTurnIsManualMaintain) {
                proactiveMaintainObserved = true;
                conversation.gateCompliance.preCompletionMaintain = true;
              }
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
        recordInjectedFromOutput(stepContent);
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
        lastHadError = true;
        conversation.friction.toolErrors.total++;
        if (stepContent.includes('target content not found in the file')) {
          conversation.friction.toolErrors.editFileTargetNotFound++;
        } else if (stepContent.includes('file does not exist')) {
          conversation.friction.toolErrors.fileDoesNotExist++;
        } else {
          conversation.friction.toolErrors.other++;
        }
      } else if (/Command exited with code [1-9]\d*/.test(stepContent)) {
        lastHadError = true;
      }
    }
  }

  if (firstTimeMs !== null && lastTimeMs !== null && lastTimeMs >= firstTimeMs) {
    conversation.durationMinutes = Math.round(((lastTimeMs - firstTimeMs) / 60000) * 10) / 10;
  }
  if (firstTimeMs !== null) {
    conversation.firstTimestampIso = new Date(firstTimeMs).toISOString();
  }
  if (lastTimeMs !== null) {
    conversation.lastTimestampIso = new Date(lastTimeMs).toISOString();
  }

  const injectedArr = Array.from(injectedConceptsSet);
  const allAssistantText = assistantTextChunks.join('\n').toLowerCase();
  let citedInjected = 0;
  for (const cFile of injectedArr) {
    const base = path.basename(cFile).toLowerCase();
    const slug = base.replace(/\.md$/i, '');
    if (allAssistantText.includes(base) || (slug.length >= 4 && allAssistantText.includes(slug))) {
      citedInjected++;
    }
  }
  const round3 = (n) => Math.round(n * 1000) / 1000;
  const resolvedHints = conversation.inferredWorkspace
    ? (bundleHints || collectWorkspaceConceptHints(conversation.inferredWorkspace))
    : bundleHints;
  conversation.efficacy.filesModified = modifiedFilesSet.size;
  conversation.efficacy.injectedConcepts = injectedArr;
  conversation.efficacy.citedInjectedConcepts = citedInjected;
  conversation.efficacy.conceptUtilizationRate = injectedArr.length > 0 ? round3(citedInjected / injectedArr.length) : null;
  conversation.efficacy.hasOkfBundleInWorkspace = Boolean(resolvedHints !== null);
  conversation.efficacy.usedOkf = Boolean(
    rawObservedLint ||
    rawObservedMaintain ||
    conversation.gateCompliance.preWorkQueries > 0 ||
    preSessionQueries > 0 ||
    conversation.efficacy.okfContextBytes > 0
  );
  conversation.efficacy.userCorrectionRate = conversation.userTurnCount > 0
    ? round3(userCorrections.length / conversation.userTurnCount)
    : 0;
  conversation.efficacy.toolErrorRate = conversation.stepCount > 0
    ? round3(conversation.friction.toolErrors.total / conversation.stepCount)
    : 0;

  conversation.gateCompliance.manualMaintainInvoked = manualMaintainInvoked;
  if (manualMaintainInvoked && !proactiveMaintainObserved) {
    conversation.gateCompliance.preCompletionMaintain = false;
  } else if (conversation.stepCount > 0 && !hasFileModifications) {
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

  return {
    fileUriToPath,
    measureOkfContextBlockBytes,
    isSyntheticUserTurn,
    sanitizeUserTurnText,
    isUserCorrectionTurn,
    isManualMaintainUserTurn,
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
