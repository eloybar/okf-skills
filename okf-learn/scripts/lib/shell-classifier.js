function splitShellCommandSegments(cmd) {
  const segments = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let braceDepth = 0;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = cmd[i + 1];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '{') {
        braceDepth++;
        current += ch;
        continue;
      }
      if (ch === '}' && braceDepth > 0) {
        braceDepth--;
        current += ch;
        continue;
      }
      if (braceDepth === 0) {
        if (ch === ';' || ch === '\n' || ch === '\r') {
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
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

const SHELL_PLUMBING_SEGMENT_RE = /^(?:(?:cd|Set-Location|pushd|popd|echo|Write-Host|Write-Output|exit|return|true|false|set|export)\b.*|\$[A-Za-z_][A-Za-z0-9_:]*\s*=.*|[A-Za-z_][A-Za-z0-9_]*=\S*\s*)$/i;

function hasUnquotedPipeOrRedirect(segment) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
    if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }
    if (inSingle || inDouble) continue;
    if (ch === '|' && segment[i + 1] !== '|' && segment[i - 1] !== '|') return true;
    if (ch === '>') {
      const prev = segment[i - 1] || '';
      const rest = segment.slice(i);
      if (/^>(?:&[12]|\/dev\/null|\$null)\b/i.test(rest) && (i === 0 || /[2*\s]/.test(prev))) continue;
      return true;
    }
  }
  return false;
}

function isOkfCliSegment(segment) {
  const trimmed = String(segment || '').trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '');
  if (hasUnquotedPipeOrRedirect(trimmed)) return false;
  if (/^(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?okf:[a-z0-9:_-]+(?:\s|$)/i.test(trimmed)) {
    return true;
  }
  const nodeMatch = trimmed.match(/^(?:&\s*)?["']?node(?:\.exe)?["']?\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (!nodeMatch) return false;
  const scriptArg = nodeMatch[1] || nodeMatch[2] || nodeMatch[3] || '';
  return /(?:^|[\\/])(?:query|maintain|lint|prune|visualize|wayfinder_taxonomy|learn|upgrade)\.js$/i.test(scriptArg);
}

function classifyShellSegments(cmd, depth = 0) {
  if (!cmd || typeof cmd !== 'string' || depth > 5) return { pure: false, hasOkf: false };
  const segments = splitShellCommandSegments(cmd);
  if (segments.length === 0) return { pure: true, hasOkf: false };
  let hasOkf = false;
  for (const seg of segments) {
    if (isOkfCliSegment(seg)) {
      hasOkf = true;
      continue;
    }
    if (SHELL_PLUMBING_SEGMENT_RE.test(seg)) {
      continue;
    }
    const psIfMatch = seg.match(/^if\s*\([^)]*(?:\$LASTEXITCODE|\$\?)[^)]*\)\s*\{([\s\S]*)\}$/i);
    if (psIfMatch) {
      const inner = classifyShellSegments(psIfMatch[1], depth + 1);
      if (!inner.pure) return { pure: false, hasOkf: false };
      if (inner.hasOkf) hasOkf = true;
      continue;
    }
    return { pure: false, hasOkf: false };
  }
  return { pure: true, hasOkf };
}

function isPureOkfShellCommand(cmd) {
  const res = classifyShellSegments(cmd, 0);
  return res.pure && res.hasOkf;
}

module.exports = {
  splitShellCommandSegments,
  SHELL_PLUMBING_SEGMENT_RE,
  isOkfCliSegment,
  classifyShellSegments,
  isPureOkfShellCommand
};
