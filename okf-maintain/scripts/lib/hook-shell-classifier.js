'use strict';

/**
 * Shell command and heredoc classifiers for the OKF Stop Gate.
 * Separates VCS/navigation commands, pure local read-only inspections,
 * OKF bundle mutations, read-only ops telemetry, and mutating/remote ops.
 */

const OKF_PATH_RE = /(?:^|[\\/])(?:docs[\\/])?okf[\\/]/i;
const OKF_SCRIPT_NAME_RE = /\b(?:lint|query|maintain|learn|visualize|wayfinder_taxonomy)\.js\b/i;
const SHELL_WRITE_OKF_RE = /(?:>>?|\btee\b(?:\s+-[a-zA-Z]+)*)\s*["']?(?:[^\s;&|'"]*[\\/])?(?:docs[\\/])?okf[\\/][^\s;&|'"]*\.md\b/i;
const SED_INPLACE_OKF_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*sed\b[\s\S]*(?:\s-[a-zA-Z]*i|\s--in-place\b)[\s\S]*(?:^|[\s"'\\/])(?:docs[\\/])?okf[\\/][^\s;&|'"]*\.md\b/i;
const PS_WRITE_OKF_RE = /\b(?:Set-Content|Out-File|Add-Content)\b[^\r\n;&|]*(?:docs[\\/])?okf[\\/][^\s;&|'"]*\.md\b/i;
const SCRIPT_WRITE_OKF_RE = /(?:(?:docs[\\/])?okf[\\/][^\s"'`]*\.md\b[\s\S]*?(?:\bopen\s*\([^)]*,\s*["'][wa]|writeFileSync|writeFile\b)|(?:\bopen\s*\([^)]*,\s*["'][wa]|writeFileSync|writeFile\b)[\s\S]*?(?:docs[\\/])?okf[\\/][^\s"'`]*\.md\b)/i;
const REMOTE_OR_OPS_RE = /\b(?:ssh|scp|sftp|rsync|kubectl|helm|docker(?!\s+(?:logs|ps|inspect|stats|images|info|version)\b)\b|systemctl(?!(?:\s+--?[A-Za-z0-9_-]+(?:=\S+)?)*\s+(?:status|is-active|is-enabled|is-failed|show|list-units|list-unit-files|list-timers|cat)\b)|rport|psexec|Invoke-Command|Enter-PSSession|plink|pscp|sshpass)\b/i;
const READONLY_OPS_RE = /\b(?:journalctl|docker\s+(?:logs|ps|inspect|stats)|systemctl(?:\s+--?[A-Za-z0-9_-]+(?:=\S+)?)*\s+(?:status|is-active|is-enabled|is-failed|show|list-units|list-unit-files|list-timers|cat))\b/i;
const ENV_ASSIGN_PREFIX_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/;
const HARMLESS_VCS_OR_NAV_RE = /^(?:cd|Set-Location|git|gh|glab|az\s+repos\s+pr\b|az\s+rest\b(?=[^\r\n]*\/pullrequests\b))/i;
const VCS_CMD_RE = /^(?:git|gh|glab|az\s+repos\s+pr\b|az\s+rest\b(?=[^\r\n]*\/pullrequests\b))/i;
const PURE_VAR_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[\s\S]*"|'[\s\S]*'|[^\s;&|]*)$/;
const PR_SUBMIT_CMD_RE = /\b(?:gh\s+pr|glab\s+mr|az\s+repos\s+pr)\b|\baz\s+rest\b[^\r\n]*\/pullrequests\b/i;
const DATA_FILE_HEREDOC_SEG_RE = /^(?:cat|tee)\b[^;&|]*?(?:>>?\s*|\s+)["']?[^\s;&|'"]+\.(?:md|txt|json)["']?(?:\s|$)/i;
const ACTIVE_OPS_EXEC_IN_HEREDOC_RE = /\b(?:subprocess|os\.system|os\.popen|paramiko|rport[-_.]|ssh\s+(?:-[A-Za-z]|\S+@\S+)|scp\s+(?:-[A-Za-z]|\S+:)|sftp\s+(?:-[A-Za-z]|\S+@\S+)|rsync\s+(?:-[A-Za-z]|\S+:)|systemctl\s+(?:restart|stop|start|reload|enable|disable)|kubectl\s+(?:exec|apply|delete|rollout|restart|scale|patch|edit|logs|get|describe)|helm\s+(?:install|upgrade|uninstall|rollback)|docker\s+(?:exec|run|restart|stop|rm))\b/i;
const LOCAL_READONLY_CMD_RE = /^(?:ls|dir|pwd|echo|printf|cat|head|tail|wc|stat|file|grep|egrep|fgrep|rg|find|sed|awk|cut|sort|uniq|tr|basename|dirname|read|test|\[|true|false|which|type|date|uname|diff|comm|du|df|realpath|readlink|Get-ChildItem|Get-Content|Get-Item|Get-Location|Select-String|Select-Object|Where-Object|Sort-Object|Measure-Object|Format-Table|Format-List|Test-Path|Write-Output|Write-Host)\b/i;
const LOCAL_CMDSUB_ALLOW_RE = /^(?:git|ls|dir|pwd|echo|printf|cat|head|tail|wc|stat|file|grep|egrep|fgrep|rg|find|sed|awk|cut|sort|uniq|tr|basename|dirname|date|uname|diff|comm|du|df|realpath|readlink|which|type)\b/i;
const OPS_CMD_BASENAME_RE = /^(?:ssh|scp|sftp|rsync|kubectl|helm|docker|systemctl|rport|psexec|Invoke-Command|Enter-PSSession|plink|pscp|sshpass|journalctl)$/i;
const SHELL_WRAPPER_WITH_VALUE_FLAG_RE = /^-(?:u|g|C|k|s|t|I|L|n|P|J)$/i;
const SUBSHELL_CMD_BASENAME_RE = /^(?:bash|sh|zsh|dash|ksh|pwsh|powershell)$/i;
const SCRIPT_RUNTIME_BASENAME_RE = /^(?:python\d*|node|ruby|perl)$/i;
const SHELL_CONTROL_PREFIX_RE = /^(?:(?:for\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b[^;&|]*|while\b|until\b|if\b|elif\b|then\b|do\b|done\b|fi\b|else\b)\s*)+/i;
const SHELL_CONTROL_ONLY_RE = /^(?:for\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b[^;&|]*|while|until|if|elif|then|do|done|fi|else)$/i;

function splitShellSegments(line) {
  const input = String(line || '');
  const segments = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';
    const next = i + 1 < input.length ? input[i + 1] : '';

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === ';') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i++;
        continue;
      }
      if (ch === '|') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function hasCommandSubstitution(seg) {
  const s = String(seg || '');
  return s.includes('$(') || /(?<!\\)`/.test(s);
}

function extractHeredocDelimsFromSegment(seg) {
  const input = String(seg || '');
  const delims = [];
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '<' && input[i + 1] === '<' && input[i + 2] !== '<' && prev !== '<') {
      const rest = input.slice(i + 2);
      const m = rest.match(/^-?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))/);
      if (m) {
        delims.push(m[1] || m[2] || m[3]);
        i += 1 + m[0].length;
      }
    }
  }
  return delims;
}

function isVcsSegmentWithoutSubstitution(seg) {
  const trimmed = String(seg || '').trim();
  if (!trimmed || hasCommandSubstitution(trimmed)) return false;
  const stripped = trimmed.replace(ENV_ASSIGN_PREFIX_RE, '');
  return VCS_CMD_RE.test(stripped);
}

function isHarmlessVcsOrNavSegment(seg) {
  const trimmed = String(seg || '').trim();
  if (!trimmed || hasCommandSubstitution(trimmed)) return false;
  if (PURE_VAR_ASSIGN_RE.test(trimmed)) return true;
  const stripped = trimmed.replace(ENV_ASSIGN_PREFIX_RE, '');
  return HARMLESS_VCS_OR_NAV_RE.test(stripped);
}

function scanQuoteState(line, initialState = { inSingle: false, inDouble: false }) {
  const input = String(line || '');
  let inSingle = Boolean(initialState.inSingle);
  let inDouble = Boolean(initialState.inDouble);
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = true;
    }
  }
  return { inSingle, inDouble };
}

function hasTrailingContinuation(line, state) {
  if (state.inSingle || state.inDouble) return false;
  const s = String(line || '').replace(/\r$/, '');
  let backslashes = 0;
  for (let i = s.length - 1; i >= 0 && s[i] === '\\'; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function parseShellLinesWithHeredocs(cmd) {
  const lines = String(cmd || '').split(/\r?\n/);
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    let headerLine = '';
    let state = { inSingle: false, inDouble: false };
    while (i < lines.length) {
      const rawLine = lines[i];
      i++;
      const nextState = scanQuoteState(rawLine, state);
      const isCont = hasTrailingContinuation(rawLine, nextState);
      if (nextState.inSingle || nextState.inDouble) {
        headerLine += rawLine + '\n';
        state = nextState;
        continue;
      }
      if (isCont) {
        headerLine += rawLine.replace(/\r$/, '').slice(0, -1) + ' ';
        state = nextState;
        continue;
      }
      headerLine += rawLine;
      state = nextState;
      break;
    }

    const segs = splitShellSegments(headerLine);
    const pending = [];
    for (const seg of segs) {
      const delims = extractHeredocDelimsFromSegment(seg);
      for (const delim of delims) {
        pending.push({
          delim,
          isVcsTarget: isVcsSegmentWithoutSubstitution(seg),
          targetSeg: seg
        });
      }
    }
    const heredocs = [];
    for (const entry of pending) {
      const bodyLines = [];
      while (i < lines.length) {
        const nextLine = lines[i];
        i++;
        if (nextLine.trim() === entry.delim) {
          break;
        }
        bodyLines.push(nextLine);
      }
      heredocs.push({
        delim: entry.delim,
        isVcsTarget: entry.isVcsTarget,
        targetSeg: entry.targetSeg,
        body: bodyLines.join('\n')
      });
    }
    blocks.push({
      headerLine,
      heredocText: heredocs.map(h => h.body).join('\n'),
      heredocs
    });
  }

  return blocks;
}

function isPureVcsOrOkfShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return false;
  const blocks = parseShellLinesWithHeredocs(trimmed);
  let totalSegments = 0;
  for (const block of blocks) {
    const segs = splitShellSegments(block.headerLine);
    for (const seg of segs) {
      if (!seg) continue;
      totalSegments++;
      if (!isHarmlessVcsOrNavSegment(seg) && !isSimpleOkfShellCommand(seg)) {
        return false;
      }
    }
  }
  return totalSegments > 0;
}

function hasUnquotedWriteRedirect(seg) {
  const input = String(seg || '');
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '>') {
      const rest = input.slice(i);
      if (prev === '2' && /^>&1(?:\s|$|;|&|\|)/.test(rest)) continue;
      if (prev === '2' && /^>\s*\/dev\/null(?:\s|$|;|&|\|)/.test(rest)) continue;
      if ((prev === '2' || prev === '*') && /^>\s*\$null(?:\s|$|;|&|\|)/i.test(rest)) continue;
      if (/^>\s*(?:\/dev\/null|\$null)(?:\s|$|;|&|\|)/i.test(rest)) continue;
      return true;
    }
  }
  return false;
}

function stripShellControlPrefixes(seg) {
  let s = String(seg || '').trim();
  while (SHELL_CONTROL_PREFIX_RE.test(s)) {
    const next = s.replace(SHELL_CONTROL_PREFIX_RE, '').trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

function extractBacktickSubstitutions(seg) {
  const input = String(seg || '');
  const subs = [];
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';
    if (ch === "'" && prev !== '\\') {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '`' && prev !== '\\') {
      let j = i + 1;
      while (j < input.length && !(input[j] === '`' && input[j - 1] !== '\\')) {
        j++;
      }
      if (j < input.length) {
        subs.push(input.slice(i + 1, j).trim());
        i = j;
      } else {
        subs.push(input.slice(i + 1).trim());
        break;
      }
    }
  }
  return subs;
}

function hasUnquotedBacktick(seg) {
  return extractBacktickSubstitutions(seg).length > 0;
}

function extractCommandSubstitutions(seg) {
  const input = String(seg || '');
  const subs = [];
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : '';
    if (ch === "'" && prev !== '\\') {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '$' && input[i + 1] === '(' && prev !== '\\') {
      let depth = 1;
      let j = i + 2;
      let innerSingle = false;
      let innerDouble = false;
      while (j < input.length && depth > 0) {
        const c = input[j];
        const p = input[j - 1];
        if (c === "'" && !innerDouble) innerSingle = !innerSingle;
        else if (c === '"' && !innerSingle && p !== '\\') innerDouble = !innerDouble;
        else if (!innerSingle && !innerDouble) {
          if (c === '(') depth++;
          else if (c === ')') depth--;
        }
        j++;
      }
      if (depth === 0) {
        subs.push(input.slice(i + 2, j - 1).trim());
        i = j - 1;
      } else {
        subs.push(input.slice(i + 2).trim());
        break;
      }
    }
  }
  return subs;
}

function isPureLocalReadonlyInspectionCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return false;
  if (commandHasRemoteOrOpsInvocation(trimmed) || commandHasReadonlyOpsInvocation(trimmed)) {
    return false;
  }
  const blocks = parseShellLinesWithHeredocs(trimmed);
  let totalSegments = 0;

  for (const block of blocks) {
    if (Array.isArray(block.heredocs) && block.heredocs.length > 0) {
      return false;
    }
    const segs = splitShellSegments(block.headerLine);
    for (const seg of segs) {
      const s = seg.trim();
      if (!s) continue;
      totalSegments++;

      if (hasUnquotedWriteRedirect(s)) return false;
      if (/\bsed\b[^\r\n]*(?:\s-[a-zA-Z]*i|\s--in-place\b)/.test(s)) return false;
      if (/\bfind\b[^\r\n]*\s-(?:exec|execdir|delete|ok|okdir)\b/.test(s)) return false;
      if (hasUnquotedBacktick(s)) return false;

      const subs = extractCommandSubstitutions(s);
      for (const inner of subs) {
        const innerSegs = splitShellSegments(inner);
        for (const innerSeg of innerSegs) {
          const isTrim = innerSeg.trim().replace(ENV_ASSIGN_PREFIX_RE, '');
          if (!isTrim) continue;
          if (!LOCAL_CMDSUB_ALLOW_RE.test(isTrim)) return false;
          if (hasUnquotedWriteRedirect(isTrim)) return false;
          if (/\bsed\b[^\r\n]*(?:\s-[a-zA-Z]*i|\s--in-place\b)/.test(isTrim)) return false;
          if (/\bfind\b[^\r\n]*\s-(?:exec|execdir|delete|ok|okdir)\b/.test(isTrim)) return false;
        }
      }

      let stripped = stripShellControlPrefixes(s);
      if (!stripped || SHELL_CONTROL_ONLY_RE.test(stripped)) {
        continue;
      }
      stripped = stripped.replace(ENV_ASSIGN_PREFIX_RE, '').trim();
      if (!stripped) continue;

      if (
        !PURE_VAR_ASSIGN_RE.test(stripped) &&
        !HARMLESS_VCS_OR_NAV_RE.test(stripped) &&
        !isSimpleOkfShellCommand(stripped) &&
        !LOCAL_READONLY_CMD_RE.test(stripped)
      ) {
        return false;
      }
    }
  }
  return totalSegments > 0;
}

function extractFirstShellToken(s) {
  const input = String(s || '').trimStart();
  if (!input) return { token: '', rest: '' };
  const first = input[0];
  if (first === '"' || first === "'") {
    let i = 1;
    while (i < input.length) {
      if (input[i] === first && (first === "'" || input[i - 1] !== '\\')) {
        return {
          token: input.slice(1, i),
          rest: input.slice(i + 1)
        };
      }
      i++;
    }
    return { token: input.slice(1), rest: '' };
  }
  const m = input.match(/^(\S+)([\s\S]*)$/);
  return m ? { token: m[1], rest: m[2] } : { token: input, rest: '' };
}

function stripLeadingCommandWrappers(seg) {
  let s = stripShellControlPrefixes(seg);
  s = s.replace(/^&\s+/, '').trim();
  s = s.replace(ENV_ASSIGN_PREFIX_RE, '').trim();
  if (!s || SHELL_CONTROL_ONLY_RE.test(s) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
    return '';
  }

  for (let pass = 0; pass < 8; pass++) {
    const { token, rest } = extractFirstShellToken(s);
    if (!token) return '';
    const base = token.replace(/^.*[/\\]/, '').toLowerCase();
    if (!/^(?:sudo|env|command|nohup|time|nice|timeout|xargs)$/.test(base)) {
      return s;
    }
    let next = rest.trimStart();
    if (base === 'env') {
      next = next.replace(ENV_ASSIGN_PREFIX_RE, '').trimStart();
    }
    while (next.startsWith('-')) {
      const flagTok = extractFirstShellToken(next);
      next = flagTok.rest.trimStart();
      if (SHELL_WRAPPER_WITH_VALUE_FLAG_RE.test(flagTok.token) && next && !next.startsWith('-')) {
        next = extractFirstShellToken(next).rest.trimStart();
      }
    }
    if (base === 'timeout' && next) {
      const durTok = extractFirstShellToken(next);
      if (/^\d+(?:\.\d+)?[smhd]?$/i.test(durTok.token)) {
        next = durTok.rest.trimStart();
      }
    }
    s = next.trim();
    if (!s) return '';
  }
  return s;
}

function extractInlineSubshellScript(rest) {
  let cur = String(rest || '').trimStart();
  while (cur.startsWith('-')) {
    const flagTok = extractFirstShellToken(cur);
    cur = flagTok.rest.trimStart();
    if (/^(?:-[a-zA-Z]*c|-Command|-c)$/i.test(flagTok.token)) {
      const scriptTok = extractFirstShellToken(cur);
      return scriptTok.token || '';
    }
  }
  return '';
}

function segmentHasOpsInvocation(seg, regex, depth = 0) {
  if (depth > 4) return false;
  const trimmed = String(seg || '').trim();
  if (!trimmed) return false;

  const subCommands = [
    ...extractCommandSubstitutions(trimmed),
    ...extractBacktickSubstitutions(trimmed)
  ];
  for (const inner of subCommands) {
    for (const innerSeg of splitShellSegments(inner)) {
      if (segmentHasOpsInvocation(innerSeg, regex, depth + 1)) return true;
    }
  }

  const commandExpr = stripLeadingCommandWrappers(trimmed);
  if (!commandExpr) return false;

  const { token, rest } = extractFirstShellToken(commandExpr);
  if (!token) return false;
  const base = token.replace(/^.*[/\\]/, '').replace(/\.(?:exe|cmd|bat)$/i, '');

  if (SUBSHELL_CMD_BASENAME_RE.test(base)) {
    const inlineScript = extractInlineSubshellScript(rest);
    if (inlineScript) {
      for (const block of parseShellLinesWithHeredocs(inlineScript)) {
        for (const innerSeg of splitShellSegments(block.headerLine)) {
          if (segmentHasOpsInvocation(innerSeg, regex, depth + 1)) return true;
        }
      }
    }
  }

  if (SCRIPT_RUNTIME_BASENAME_RE.test(base) && /(?:^|\s)-(?:c|e)\s+/i.test(rest)) {
    if (ACTIVE_OPS_EXEC_IN_HEREDOC_RE.test(rest)) return true;
  }

  if (!OPS_CMD_BASENAME_RE.test(base)) return false;
  const anchored = new RegExp(`^(?:${regex.source})${''}`, regex.flags.replace('g', ''));
  return anchored.test(`${base}${rest}`);
}

function commandMatchesOpsRegex(cmd, regex) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return false;
  const blocks = parseShellLinesWithHeredocs(trimmed);
  let hasPrSubmission = false;
  for (const block of blocks) {
    const segs = splitShellSegments(block.headerLine);
    for (const seg of segs) {
      if (seg && PR_SUBMIT_CMD_RE.test(seg)) {
        hasPrSubmission = true;
      }
    }
  }
  for (const block of blocks) {
    const segs = splitShellSegments(block.headerLine);
    for (const seg of segs) {
      if (!seg) continue;
      if (isHarmlessVcsOrNavSegment(seg) || isSimpleOkfShellCommand(seg)) continue;
      if (segmentHasOpsInvocation(seg, regex)) return true;
    }
    if (Array.isArray(block.heredocs) && block.heredocs.length > 0) {
      for (const h of block.heredocs) {
        if (h.isVcsTarget) continue;
        const target = String(h.targetSeg || '').trim();
        if (target && !hasCommandSubstitution(target) && DATA_FILE_HEREDOC_SEG_RE.test(target)) {
          continue;
        }
        if (
          hasPrSubmission &&
          target &&
          !hasCommandSubstitution(target) &&
          /^(?:cat|tee)\b/i.test(target) &&
          !ACTIVE_OPS_EXEC_IN_HEREDOC_RE.test(h.body)
        ) {
          continue;
        }
        if (regex.test(h.body)) {
          return true;
        }
      }
    }
  }
  return false;
}

function commandHasRemoteOrOpsInvocation(cmd) {
  return commandMatchesOpsRegex(cmd, REMOTE_OR_OPS_RE);
}

function commandHasReadonlyOpsInvocation(cmd) {
  return commandMatchesOpsRegex(cmd, READONLY_OPS_RE);
}

function commandMutatesOkfBundle(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed || !OKF_PATH_RE.test(trimmed)) return false;
  const blocks = parseShellLinesWithHeredocs(trimmed);
  for (const block of blocks) {
    const segs = splitShellSegments(block.headerLine);
    for (const seg of segs) {
      const s = seg.trim();
      if (!s) continue;
      if (SHELL_WRITE_OKF_RE.test(s) || SED_INPLACE_OKF_RE.test(s) || PS_WRITE_OKF_RE.test(s)) {
        return true;
      }
      if (/\b(?:python\d*|node)\b/i.test(s) && SCRIPT_WRITE_OKF_RE.test(s)) {
        return true;
      }
    }
    if (Array.isArray(block.heredocs)) {
      for (const h of block.heredocs) {
        if (h.isVcsTarget) continue;
        if (/\b(?:python\d*|node)\b/i.test(h.targetSeg || '') && SCRIPT_WRITE_OKF_RE.test(h.body)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isSimpleOkfShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed || !OKF_SCRIPT_NAME_RE.test(trimmed)) return false;
  const segments = splitShellSegments(trimmed);
  if (segments.length === 0) return false;
  return segments.every(seg =>
    (OKF_SCRIPT_NAME_RE.test(seg) || /^(?:cd|Set-Location)\b/i.test(seg)) &&
    !segmentHasOpsInvocation(seg, REMOTE_OR_OPS_RE) &&
    !segmentHasOpsInvocation(seg, READONLY_OPS_RE)
  );
}

module.exports = {
  OKF_PATH_RE,
  splitShellSegments,
  hasCommandSubstitution,
  extractHeredocDelimsFromSegment,
  isVcsSegmentWithoutSubstitution,
  isHarmlessVcsOrNavSegment,
  scanQuoteState,
  hasTrailingContinuation,
  parseShellLinesWithHeredocs,
  isPureVcsOrOkfShellCommand,
  hasUnquotedWriteRedirect,
  stripShellControlPrefixes,
  extractBacktickSubstitutions,
  hasUnquotedBacktick,
  extractCommandSubstitutions,
  isPureLocalReadonlyInspectionCommand,
  extractFirstShellToken,
  stripLeadingCommandWrappers,
  extractInlineSubshellScript,
  segmentHasOpsInvocation,
  commandMatchesOpsRegex,
  commandHasRemoteOrOpsInvocation,
  commandHasReadonlyOpsInvocation,
  commandMutatesOkfBundle,
  isSimpleOkfShellCommand
};
