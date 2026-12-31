'use strict';

/**
 * JSONL transcript inspection for the OKF Stop Gate.
 * Detects whether the current real user turn executed operational/troubleshooting
 * shell commands without maintaining the OKF bundle.
 */

const fs = require('fs');
const {
  OKF_PATH_RE,
  isSimpleOkfShellCommand,
  isPureVcsOrOkfShellCommand,
  isPureLocalReadonlyInspectionCommand,
  commandHasRemoteOrOpsInvocation,
  commandHasReadonlyOpsInvocation,
  commandMutatesOkfBundle
} = require('./hook-shell-classifier.js');

const OKF_MAINTAIN_CMD_RE = /\bmaintain\.js\b|\blearn\.js\b[^\r\n]*--bind\b/i;
const SYNTHETIC_USER_PREFIX_RE = /^\s*(?:Base directory for this skill:|Stop hook feedback:|This session is being continued from a previous conversation that ran out of context\b|<local-command-caveat>|\[Request interrupted by user\b)/i;

function extractUserText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(b => b && b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n');
}

function isRealUserTurn(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.type === 'USER_INPUT') {
    const text = String(rec.content || '');
    return !SYNTHETIC_USER_PREFIX_RE.test(text) && Boolean(text.trim());
  }
  if (rec.type !== 'user') return false;
  if (rec.isMeta || rec.isSidechain || rec.isCompactSummary) return false;
  const content = rec.message && rec.message.content;
  if (Array.isArray(content) && content.some(b => b && b.type === 'tool_result')) {
    return false;
  }
  const text = extractUserText(content);
  if (SYNTHETIC_USER_PREFIX_RE.test(text)) return false;
  return Boolean(text.trim() || (Array.isArray(content) && content.length > 0));
}

function inspectCurrentTurnForUnmaintainedOps(transcriptPath) {
  const empty = {
    shouldNudge: false,
    maintainedInTurn: false,
    hasRemoteOrOpsCommand: false,
    readonlyOpsCalls: 0,
    nonOkfShellCalls: 0
  };
  if (!transcriptPath || typeof transcriptPath !== 'string') return empty;
  let raw;
  try {
    if (!fs.existsSync(transcriptPath)) return empty;
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch (e) {
    return empty;
  }

  const records = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch (e) {}
  }

  let lastUserIdx = -1;
  for (let i = records.length - 1; i >= 0; i--) {
    if (isRealUserTurn(records[i])) {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) return empty;

  let maintainedInTurn = false;
  let hasRemoteOrOpsCommand = false;
  let readonlyOpsCalls = 0;
  let nonOkfShellCalls = 0;

  function inspectToolInvocation(toolName, input) {
    const name = String(toolName || '');
    const args = (input && typeof input === 'object') ? input : {};
    if (/^(?:Edit|Write|MultiEdit|edit_file|write_file)$/i.test(name)) {
      const target = String(args.file_path || args.path || args.Path || '');
      if (target && OKF_PATH_RE.test(target)) {
        maintainedInTurn = true;
      }
    } else if (/^(?:Bash|PowerShell|powershell|pwsh|run_command)$/i.test(name)) {
      const cmd = String(args.command || args.CommandLine || '');
      if (OKF_MAINTAIN_CMD_RE.test(cmd) || commandMutatesOkfBundle(cmd)) {
        maintainedInTurn = true;
      }
      if (args.run_in_background === true || args.IsDaemon === true) {
        return;
      }
      if (
        isSimpleOkfShellCommand(cmd) ||
        isPureVcsOrOkfShellCommand(cmd) ||
        isPureLocalReadonlyInspectionCommand(cmd)
      ) {
        return;
      }
      nonOkfShellCalls++;
      if (commandHasRemoteOrOpsInvocation(cmd)) {
        hasRemoteOrOpsCommand = true;
      } else if (commandHasReadonlyOpsInvocation(cmd)) {
        readonlyOpsCalls++;
      }
    }
  }

  for (let i = lastUserIdx + 1; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== 'object') continue;
    if (rec.type === 'PLANNER_RESPONSE' && Array.isArray(rec.tool_calls)) {
      for (const tc of rec.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        inspectToolInvocation(tc.name, tc.args);
      }
      continue;
    }
    if (rec.type !== 'assistant' || !rec.message || !Array.isArray(rec.message.content)) {
      continue;
    }
    for (const block of rec.message.content) {
      if (!block || block.type !== 'tool_use') continue;
      inspectToolInvocation(block.name, block.input);
    }
  }

  return {
    shouldNudge: !maintainedInTurn && (hasRemoteOrOpsCommand || readonlyOpsCalls >= 2 || nonOkfShellCalls >= 4),
    maintainedInTurn,
    hasRemoteOrOpsCommand,
    readonlyOpsCalls,
    nonOkfShellCalls
  };
}

module.exports = {
  extractUserText,
  isRealUserTurn,
  inspectCurrentTurnForUnmaintainedOps
};
