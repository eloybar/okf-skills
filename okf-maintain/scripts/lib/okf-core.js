const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync: defaultExecFileSync } = require('child_process');

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;

  const yamlText = match[1];
  const result = {};
  const lines = yamlText.split(/\r?\n/);

  function stripInlineComment(str) {
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '"' && !inSingle && (i === 0 || str[i - 1] !== '\\')) {
        inDouble = !inDouble;
      } else if (ch === "'" && !inDouble) {
        if (inSingle && str[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = !inSingle;
      } else if (ch === '#' && !inDouble && !inSingle) {
        if (i === 0 || /\s/.test(str[i - 1])) {
          return str.slice(0, i).trimEnd();
        }
      }
    }
    return str.trimEnd();
  }

  function unquote(s) {
    s = stripInlineComment(s.trim()).trim();
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
      return s.slice(1, -1).replace(/\\(["\\nt])/g, (_, ch) => {
        if (ch === 'n') return '\n';
        if (ch === 't') return '\t';
        return ch;
      });
    }
    if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
    return s;
  }

  function splitByTopLevelComma(str) {
    const parts = [];
    let current = '';
    let inQuotes = false;
    let quoteChar = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if ((ch === '"' || ch === "'") && (i === 0 || str[i - 1] !== '\\')) {
        if (!inQuotes) {
          inQuotes = true;
          quoteChar = ch;
        } else if (ch === quoteChar) {
          inQuotes = false;
        }
      }
      if (ch === ',' && !inQuotes) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
  }

  function parseInlineObject(str) {
    const inner = str.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const part of splitByTopLevelComma(inner)) {
      const cIdx = part.indexOf(':');
      if (cIdx !== -1) {
        const k = part.slice(0, cIdx).trim();
        const v = unquote(part.slice(cIdx + 1));
        obj[k] = v;
      }
    }
    return obj;
  }

  function parseBlockScalar(header, parentIndent, startLineIdx) {
    const style = header[0]; // '|' or '>'
    const chomp = header[1] === '-' ? 'strip' : (header[1] === '+' ? 'keep' : 'clip');
    const collected = [];
    let blockIndent = null;
    let j = startLineIdx + 1;

    for (; j < lines.length; j++) {
      const raw = lines[j];
      if (raw.trim() === '') {
        collected.push('');
        continue;
      }
      const lineIndent = raw.search(/\S/);
      if (lineIndent <= parentIndent) {
        break;
      }
      if (blockIndent === null) {
        blockIndent = lineIndent;
      }
      collected.push(raw.slice(Math.min(blockIndent, lineIndent)));
    }

    let trailingBlanks = 0;
    while (collected.length > 0 && collected[collected.length - 1] === '') {
      collected.pop();
      trailingBlanks++;
    }

    let text = '';
    if (style === '|') {
      text = collected.join('\n');
    } else {
      // Folded scalar (>): join consecutive non-empty unindented lines with spaces; preserve blank lines & indented lines
      let out = '';
      let prevNonEmptyUnindented = false;
      for (let idx = 0; idx < collected.length; idx++) {
        const ln = collected[idx];
        if (ln === '') {
          out += '\n';
          prevNonEmptyUnindented = false;
        } else {
          const isMoreIndented = /^\s/.test(ln);
          if (idx > 0) {
            if (prevNonEmptyUnindented && !isMoreIndented) {
              out += ' ';
            } else if (!out.endsWith('\n')) {
              out += '\n';
            }
          }
          out += ln;
          prevNonEmptyUnindented = !isMoreIndented;
        }
      }
      text = out;
    }

    if (chomp === 'clip' && (collected.length > 0 || trailingBlanks > 0)) {
      text += '\n';
    } else if (chomp === 'keep') {
      text += '\n'.repeat(1 + trailingBlanks);
    }

    return { value: text, nextIndex: j - 1 };
  }

  let currentKey = null;
  let currentList = null;
  let currentMap = null;
  let currentListObj = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.search(/\S/);

    // Top-level key
    if (indent === 0) {
      currentList = null;
      currentMap = null;
      currentListObj = null;

      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;

      const key = trimmed.slice(0, colonIdx).trim();
      const rawVal = stripInlineComment(trimmed.slice(colonIdx + 1).trim()).trim();
      currentKey = key;

      if (!rawVal) {
        result[key] = null;
      } else if (/^[|>][+-]?$/.test(rawVal)) {
        const block = parseBlockScalar(rawVal, indent, i);
        result[key] = block.value;
        i = block.nextIndex;
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1).trim();
        result[key] = inner ? splitByTopLevelComma(inner).map(unquote).filter(Boolean) : [];
      } else if (rawVal.startsWith('{') && rawVal.endsWith('}')) {
        result[key] = parseInlineObject(rawVal);
      } else {
        result[key] = unquote(rawVal);
      }
    } else if (currentKey) {
      // Indented under currentKey
      if (trimmed.startsWith('-')) {
        if (!Array.isArray(result[currentKey])) {
          result[currentKey] = [];
        }
        currentList = result[currentKey];
        currentMap = null;

        const afterDash = stripInlineComment(trimmed.slice(1).trim()).trim();
        if (!afterDash) {
          currentListObj = {};
          currentList.push(currentListObj);
        } else if (afterDash.startsWith('{') && afterDash.endsWith('}')) {
          currentListObj = null;
          currentList.push(parseInlineObject(afterDash));
        } else {
          const colonIdx = afterDash.indexOf(':');
          const looksLikeKeyVal = colonIdx !== -1 && !afterDash.startsWith('"') && !afterDash.startsWith("'") && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(afterDash);
          if (looksLikeKeyVal) {
            currentListObj = {};
            const k = afterDash.slice(0, colonIdx).trim();
            const vRaw = afterDash.slice(colonIdx + 1).trim();
            if (/^[|>][+-]?$/.test(vRaw)) {
              const block = parseBlockScalar(vRaw, indent + 2, i);
              currentListObj[k] = block.value;
              i = block.nextIndex;
            } else {
              currentListObj[k] = unquote(vRaw);
            }
            currentList.push(currentListObj);
          } else {
            currentListObj = null;
            currentList.push(unquote(afterDash));
          }
        }
      } else {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx !== -1) {
          const k = trimmed.slice(0, colonIdx).trim();
          const vRaw = stripInlineComment(trimmed.slice(colonIdx + 1).trim()).trim();

          let parsedVal;
          if (/^[|>][+-]?$/.test(vRaw)) {
            const block = parseBlockScalar(vRaw, indent, i);
            parsedVal = block.value;
            i = block.nextIndex;
          } else if (vRaw.startsWith('[') && vRaw.endsWith(']')) {
            const inner = vRaw.slice(1, -1).trim();
            parsedVal = inner ? splitByTopLevelComma(inner).map(unquote).filter(Boolean) : [];
          } else if (vRaw.startsWith('{') && vRaw.endsWith('}')) {
            parsedVal = parseInlineObject(vRaw);
          } else {
            parsedVal = unquote(vRaw);
          }

          if (currentListObj) {
            currentListObj[k] = parsedVal;
          } else {
            if (!result[currentKey] || typeof result[currentKey] !== 'object' || Array.isArray(result[currentKey])) {
              result[currentKey] = {};
            }
            currentMap = result[currentKey];
            currentMap[k] = parsedVal;
          }
        }
      }
    }
  }

  return result;
}

let _okfCachedVersion;

function detectRuntimeMetadata() {
  if (_okfCachedVersion === undefined) {
    _okfCachedVersion = null;
    try {
      const pkgCandidates = [
        path.resolve(__dirname, '..', '..', '..', 'package.json'),
        path.resolve(__dirname, '..', '..', 'package.json'),
        path.resolve(__dirname, '..', 'package.json')
      ];
      for (const pkgPath of pkgCandidates) {
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (pkg && pkg.version) {
            _okfCachedVersion = String(pkg.version).trim();
            break;
          }
        }
      }
      if (!_okfCachedVersion) {
        const skillCandidates = [
          path.resolve(__dirname, '..', '..', 'SKILL.md'),
          path.resolve(__dirname, '..', 'SKILL.md')
        ];
        for (const skillMd of skillCandidates) {
          if (fs.existsSync(skillMd)) {
            const m = fs.readFileSync(skillMd, 'utf8').match(/^version:\s*([0-9.]+)/m);
            if (m) {
              _okfCachedVersion = m[1];
              break;
            }
          }
        }
      }
    } catch (e) {}
  }

  const conversationId =
    process.env.ANTIGRAVITY_CONVERSATION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    process.env.OKF_CONVERSATION_ID ||
    null;
  const runtime = (process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_LS_ADDRESS)
    ? 'antigravity'
    : ((process.env.CLAUDE_SESSION_ID || process.env.CLAUDE_CONFIG_DIR || process.env.CLAUDECODE)
      ? 'claude-code'
      : 'cli');
  const model =
    process.env.OKF_MODEL ||
    process.env.ANTIGRAVITY_MODEL ||
    process.env.ANTHROPIC_MODEL ||
    null;

  return {
    conversationId,
    runtime,
    model,
    okfVersion: _okfCachedVersion
  };
}

function resolveTelemetryPath(args = []) {
  if (process.env.OKF_DISABLE_TELEMETRY === '1' || process.env.OKF_INTERNAL_CALL === '1') return null;
  const idx = args.indexOf('--telemetry');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_PATH) return path.resolve(process.env.OKF_TELEMETRY_PATH);
  try {
    const cwdNorm = path.resolve(process.cwd()).toLowerCase();
    const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
    if (cwdNorm.startsWith(tmpNorm)) return null;
  } catch (e) {}
  return path.join(os.homedir(), '.okf', 'telemetry.jsonl');
}

function resolveTelemetryArchivePath(args = []) {
  if (
    process.env.OKF_DISABLE_TELEMETRY === '1' ||
    process.env.OKF_INTERNAL_CALL === '1' ||
    process.env.OKF_DISABLE_TELEMETRY_ARCHIVE === '1'
  ) return null;
  const idx = args.indexOf('--telemetry-archive');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_ARCHIVE_PATH) return path.resolve(process.env.OKF_TELEMETRY_ARCHIVE_PATH);
  const telPath = resolveTelemetryPath(args);
  if (!telPath) return null;
  return path.join(path.dirname(telPath), 'warehouse', 'telemetry-archive.jsonl');
}

function debugLog(scope, err) {
  if (process.env.OKF_DEBUG !== '1') return;
  const detail = err && err.message ? err.message : String(err);
  process.stderr.write(`[okf-debug:${scope}] ${detail}\n`);
}

function getFlagValue(args = [], flag, defaultValue = null) {
  if (!Array.isArray(args)) return defaultValue;
  const idx = args.indexOf(flag);
  return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : defaultValue;
}

function recordTelemetry(entry, args = []) {
  const telPath = resolveTelemetryPath(args);
  const archivePath = resolveTelemetryArchivePath(args);
  if (!telPath && !archivePath) return;

  const meta = detectRuntimeMetadata();
  const payload = { timestamp: new Date().toISOString() };
  if (meta.conversationId) payload.conversationId = meta.conversationId;
  if (meta.runtime) payload.runtime = meta.runtime;
  if (meta.model) payload.model = meta.model;
  if (meta.okfVersion) payload.okfVersion = meta.okfVersion;
  Object.assign(payload, entry);
  const line = JSON.stringify(payload) + '\n';

  if (telPath) {
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(telPath, line, 'utf8');
    } catch (e) {
      debugLog('telemetry-write', e);
    }
  }
  if (archivePath && archivePath !== telPath) {
    try {
      const archDir = path.dirname(archivePath);
      if (!fs.existsSync(archDir)) fs.mkdirSync(archDir, { recursive: true });
      fs.appendFileSync(archivePath, line, 'utf8');
    } catch (e) {
      debugLog('telemetry-archive-write', e);
    }
  }
}

function getConceptBody(content) {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return content;
  return content.slice(match[0].length).trim();
}

function serializeFrontmatter(fm) {
  let out = '---\n';

  function formatScalar(val) {
    if (val === undefined || val === null) return '';
    const str = String(val);
    if (str.includes(':') || str.includes('#') || str.includes('[') || str.includes(']') || str.includes('{') || str.includes('}') || str.includes(',')) {
      if (str.startsWith('http://') || str.startsWith('https://') || str.startsWith('file://') || str.startsWith('bigquery://')) {
        if (!str.includes(',') && !str.includes('#') && !str.includes(' ')) return str;
      }
      return `"${str.replace(/"/g, '\\"')}"`;
    }
    return str;
  }

  const orderedKeys = [
    'okf_version', 'type', 'title', 'description', 'resource', 'tags',
    'status', 'stale_after', 'archived_at', 'generated', 'verified',
    'sources', 'usage_window', 'runtime', 'parameters', 'computation', 'executor', 'attester'
  ];

  const allKeys = Array.from(new Set([...orderedKeys, ...Object.keys(fm)]));

  for (const key of allKeys) {
    if (!(key in fm) || fm[key] === undefined || fm[key] === null) continue;
    const val = fm[key];

    if (key === 'tags' && Array.isArray(val)) {
      out += `tags: [${val.map(formatScalar).join(', ')}]\n`;
    } else if (Array.isArray(val)) {
      if (val.length === 0) continue;
      out += `${key}:\n`;
      for (const item of val) {
        if (typeof item === 'object' && item !== null) {
          const entries = Object.entries(item).filter(([, v]) => v !== undefined && v !== null);
          if (entries.length === 0) continue;
          const [firstK, firstV] = entries[0];
          const firstFormatted = Array.isArray(firstV)
            ? `[${firstV.map(formatScalar).join(', ')}]`
            : formatScalar(firstV);
          out += `  - ${firstK}: ${firstFormatted}\n`;
          for (let idx = 1; idx < entries.length; idx++) {
            const [k, v] = entries[idx];
            if (Array.isArray(v)) {
              out += `    ${k}: [${v.map(formatScalar).join(', ')}]\n`;
            } else {
              out += `    ${k}: ${formatScalar(v)}\n`;
            }
          }
        } else {
          out += `  - ${formatScalar(item)}\n`;
        }
      }
    } else if (typeof val === 'object') {
      out += `${key}:\n`;
      for (const [k, v] of Object.entries(val)) {
        if (v === undefined || v === null) continue;
        if (Array.isArray(v)) {
          out += `  ${k}: [${v.map(formatScalar).join(', ')}]\n`;
        } else {
          out += `  ${k}: ${formatScalar(v)}\n`;
        }
      }
    } else {
      out += `${key}: ${formatScalar(val)}\n`;
    }
  }

  out += '---';
  return out;
}

function stripTrailingSep(p) {
  if (!p || typeof p !== 'string') return p;
  const norm = path.normalize(p);
  const root = path.parse(norm).root;
  if (norm === root) return norm;
  return norm.replace(/[\\/]+$/, '');
}

function resolveResourceLocalPath(resourceUri, workspaceRoot, bundleRoot = null) {
  if (!resourceUri || typeof resourceUri !== 'string') return null;
  const trimmed = resourceUri.trim();
  if (!trimmed) return null;
  // Ignore non-file:// URI schemes (https://, bigquery://, gs://, git:323eae6:..., urn:..., etc.)
  if (/^(?!file:\/\/)[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(trimmed)) return null;
  if (/^(?!file:)[a-zA-Z][a-zA-Z0-9+.-]+:/i.test(trimmed)) return null;
  // Ignore scope descriptors (§5.1, e.g. "all queries in BigQuery project X" or "src/ (excluding tests/)")
  if (/\s+\((?:excluding|including)\b/i.test(trimmed)) return null;
  if (!/^file:\/\//i.test(trimmed) && /\s/.test(trimmed) && !/[\/\\]/.test(trimmed)) return null;

  const isFileUri = /^file:\/\//i.test(trimmed);
  let localPath = trimmed.replace(/^file:\/\/\/?/, '').replace(/[?#].*$/, '');
  if (/%[0-9A-Fa-f]{2}/.test(localPath)) {
    try {
      localPath = decodeURIComponent(localPath);
    } catch (e) {}
  }
  if (!isFileUri && localPath.startsWith('/') && bundleRoot) {
    const bundleCandidate = stripTrailingSep(path.join(bundleRoot, localPath.slice(1)));
    if (fs.existsSync(bundleCandidate)) return bundleCandidate;
    const workspaceCandidate = stripTrailingSep(path.join(workspaceRoot, localPath.slice(1)));
    if (fs.existsSync(workspaceCandidate)) return workspaceCandidate;
  }
  if (path.isAbsolute(localPath)) {
    const absNorm = stripTrailingSep(localPath);
    if (fs.existsSync(absNorm)) return absNorm;
    const stripped = localPath.replace(/^[\/\\]+/, '');
    const relCandidate = stripTrailingSep(path.join(workspaceRoot, stripped));
    if (fs.existsSync(relCandidate)) return relCandidate;
    return absNorm;
  }
  if (bundleRoot) {
    const bundleRelCandidate = stripTrailingSep(path.join(bundleRoot, localPath));
    if (fs.existsSync(bundleRelCandidate) && !fs.existsSync(path.join(workspaceRoot, localPath))) {
      return bundleRelCandidate;
    }
  }
  return stripTrailingSep(path.join(workspaceRoot, localPath));
}

const LOG_ARCHIVE_NAME_RE = /^log-\d{4}(?:-\d{2})?\.md$/i;

function isLogArchiveFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  const absFile = path.resolve(filePath);
  const absArchive = path.resolve(bundleRoot, 'archive');
  if (!absFile.toLowerCase().startsWith(absArchive.toLowerCase() + path.sep)) return false;
  const rel = path.relative(absArchive, absFile).replace(/\\/g, '/');
  return !rel.includes('/') && LOG_ARCHIVE_NAME_RE.test(rel);
}

function isReservedBundleFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  if (isLogArchiveFile(filePath, bundleRoot)) return true;
  const absFile = path.resolve(filePath).toLowerCase();
  const absBundle = path.resolve(bundleRoot).toLowerCase();
  if (!absFile.startsWith(absBundle + path.sep)) return false;
  const base = path.basename(absFile);
  return base === 'log.md' || base === 'index.md' || base === 'viz.html';
}

function createGitDriftCore({
  execFileSync = defaultExecFileSync,
  parseFrontmatter: customParseFrontmatter = parseFrontmatter,
  isReservedBundleFile: customIsReservedBundleFile = isReservedBundleFile
} = {}) {
const gitModifiedCache = new Map();
const gitDirtySetByCwd = new Map();
const gitDirtyOrigListByScope = new Map();
const gitTopLevelByCwd = new Map();
const gitRepoCommitMapByTop = new Map();
const gitRepoCommitHashByTop = new Map();
const gitRepoCommitFilesByTop = new Map();
const gitRepoHeadByTop = new Map();
const gitCommitOnlyCache = new Map();
const canonicalPathCache = new Map();

function resetGitCaches() {
  gitModifiedCache.clear();
  gitDirtySetByCwd.clear();
  gitDirtyOrigListByScope.clear();
  gitCommitOnlyCache.clear();
  canonicalPathCache.clear();
}

function canonicalPath(p) {
  const abs = path.resolve(p);
  const cacheKey = process.platform === 'win32' ? abs.toLowerCase() : abs;
  if (canonicalPathCache.has(cacheKey)) {
    return canonicalPathCache.get(cacheKey);
  }
  try {
    const resolved = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
    canonicalPathCache.set(cacheKey, resolved);
    return resolved;
  } catch (e) {
    return abs;
  }
}

function getGitTopLevel(execCwd) {
  const normCwd = canonicalPath(execCwd).toLowerCase();
  if (gitTopLevelByCwd.has(normCwd)) {
    return gitTopLevelByCwd.get(normCwd);
  }
  let topLevel = null;
  try {
    const rawTop = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: execCwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    topLevel = rawTop ? canonicalPath(rawTop) : null;
  } catch (e) {
    topLevel = null;
  }
  gitTopLevelByCwd.set(normCwd, topLevel);
  return topLevel;
}

function resolveGitScope(execCwd, targetFile = null) {
  const topLevel = getGitTopLevel(execCwd);
  if (!topLevel) return null;
  const absTop = canonicalPath(topLevel);
  const absExec = canonicalPath(execCwd);
  const relExec = path.relative(absTop, absExec);
  const isInsideTop = Boolean(relExec && !relExec.startsWith('..') && !path.isAbsolute(relExec));
  const isSubpkgRoot =
    isInsideTop &&
    (fs.existsSync(path.join(absExec, 'docs', 'okf')) || fs.existsSync(path.join(absExec, 'okf')));

  if (isSubpkgRoot) {
    if (targetFile) {
      const absTarget = canonicalPath(targetFile);
      const relTarget = path.relative(absExec, absTarget);
      if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
        return { topLevel: absTop, scopeRoot: absTop, scopeKey: absTop.toLowerCase(), relPathspec: null };
      }
    }
    return {
      topLevel: absTop,
      scopeRoot: absExec,
      scopeKey: absExec.toLowerCase(),
      relPathspec: relExec.replace(/\\/g, '/')
    };
  }
  return { topLevel: absTop, scopeRoot: absTop, scopeKey: absTop.toLowerCase(), relPathspec: null };
}

function getRepoCommitTimeMap(execCwd, forceRefresh = false, targetFile = null) {
  const scope = resolveGitScope(execCwd, targetFile);
  if (!scope) return new Map();
  const { topLevel, scopeRoot, scopeKey, relPathspec } = scope;
  if (!forceRefresh && gitRepoCommitMapByTop.has(scopeKey)) {
    return gitRepoCommitMapByTop.get(scopeKey);
  }
  let headSha = null;
  try {
    headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: topLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (e) {}

  if (headSha && gitRepoCommitMapByTop.has(scopeKey) && gitRepoHeadByTop.get(scopeKey) === headSha) {
    return gitRepoCommitMapByTop.get(scopeKey);
  }

  const commitMap = new Map();
  const commitHashMap = new Map();
  const commitFilesMap = new Map();
  const cachePath = headSha
    ? path.join(os.tmpdir(), `okf-gitlog-v2-${Buffer.from(scopeKey).toString('hex').slice(-24)}-${headSha}.json`)
    : null;

  let loadedFromDisk = false;
  if (cachePath && fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (parsed && parsed.v === 2 && Array.isArray(parsed.hashes) && Array.isArray(parsed.entries)) {
        const { hashes, entries, mdCommits } = parsed;
        for (const [relP, iso, hIdx] of entries) {
          const absP = path.resolve(scopeRoot, relP).toLowerCase();
          commitMap.set(absP, iso);
          if (hIdx >= 0 && hashes[hIdx]) commitHashMap.set(absP, hashes[hIdx]);
        }
        if (Array.isArray(mdCommits)) {
          for (const [hIdx, relArr] of mdCommits) {
            const h = hashes[hIdx];
            if (h && Array.isArray(relArr)) {
              commitFilesMap.set(h, new Set(relArr.map(rp => path.resolve(scopeRoot, rp).toLowerCase())));
            }
          }
        }
        loadedFromDisk = true;
      }
    } catch (e) {}
  }

  if (!loadedFromDisk) {
    try {
      const logArgs = ['-c', 'core.quotepath=false', 'log', '-m', '--format=__OKF_COMMIT__%H|%aI', '--name-only'];
      if (relPathspec) logArgs.push('--', relPathspec);
      const out = execFileSync('git', logArgs, {
        cwd: topLevel,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024
      });
      let currentHash = null;
      let currentIso = null;
      for (const rawLine of out.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('__OKF_COMMIT__')) {
          const payload = line.slice('__OKF_COMMIT__'.length).trim();
          const sepIdx = payload.indexOf('|');
          if (sepIdx !== -1) {
            currentHash = payload.slice(0, sepIdx);
            currentIso = payload.slice(sepIdx + 1).trim();
          } else {
            currentHash = payload;
            currentIso = payload;
          }
        } else if (currentIso) {
          const cleaned = line.replace(/^"|"$/g, '');
          const absPath = path.resolve(topLevel, cleaned).toLowerCase();
          if (currentHash && absPath.endsWith('.md')) {
            if (!commitFilesMap.has(currentHash)) {
              commitFilesMap.set(currentHash, new Set());
            }
            commitFilesMap.get(currentHash).add(absPath);
          }
          if (!commitMap.has(absPath)) {
            commitMap.set(absPath, currentIso);
            if (currentHash) commitHashMap.set(absPath, currentHash);
          }
        }
      }
      if (cachePath && commitMap.size > 0) {
        try {
          const hashToIdx = new Map();
          const hashes = [];
          const entries = [];
          for (const [absP, iso] of commitMap.entries()) {
            const h = commitHashMap.get(absP) || '';
            let hIdx = -1;
            if (h) {
              hIdx = hashToIdx.get(h);
              if (hIdx === undefined) {
                hIdx = hashes.length;
                hashes.push(h);
                hashToIdx.set(h, hIdx);
              }
            }
            entries.push([path.relative(scopeRoot, absP), iso, hIdx]);
          }
          const mdCommits = [];
          for (const [h, hIdx] of hashToIdx.entries()) {
            const set = commitFilesMap.get(h);
            if (set && set.size > 0) {
              mdCommits.push([hIdx, Array.from(set, p => path.relative(scopeRoot, p))]);
            }
          }
          fs.writeFileSync(
            cachePath,
            JSON.stringify({ v: 2, hashes, entries, mdCommits }),
            'utf8'
          );
        } catch (e) {}
      }
    } catch (e) {
      // Ignore git log errors
    }
  }
  gitRepoCommitMapByTop.set(scopeKey, commitMap);
  gitRepoCommitHashByTop.set(scopeKey, commitHashMap);
  gitRepoCommitFilesByTop.set(scopeKey, commitFilesMap);
  if (headSha) gitRepoHeadByTop.set(scopeKey, headSha);
  return commitMap;
}

function getRepoDirtySet(execCwd, targetFile = null) {
  const scope = resolveGitScope(execCwd, targetFile);
  if (!scope) {
    return new Set();
  }
  const { topLevel, scopeKey, relPathspec } = scope;
  if (gitDirtySetByCwd.has(scopeKey)) {
    return gitDirtySetByCwd.get(scopeKey);
  }
  const dirtySet = new Set();
  const origEntries = [];
  try {
    const statusArgs = ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'];
    if (relPathspec) statusArgs.push('--', relPathspec);
    const statusOut = execFileSync('git', statusArgs, {
      cwd: topLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    for (const line of statusOut.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const m = line.match(/^\s*([MADRCU?!]{1,2})\s+(.*)$/);
      if (!m) continue;
      const statusCode = m[1];
      let rawPath = m[2].trim();
      if (rawPath.includes(' -> ')) rawPath = rawPath.split(' -> ').pop().trim();
      rawPath = rawPath.replace(/^"|"$/g, '');
      const absOrig = path.resolve(topLevel, rawPath);
      dirtySet.add(absOrig.toLowerCase());
      if (!statusCode.includes('D') && !statusCode.includes('!')) {
        origEntries.push(absOrig);
      }
    }
  } catch (e) {
    // Ignore git status errors
  }
  gitDirtySetByCwd.set(scopeKey, dirtySet);
  gitDirtyOrigListByScope.set(scopeKey, origEntries);
  return dirtySet;
}

function getRepoDirtyOrigEntries(execCwd) {
  const scope = resolveGitScope(execCwd);
  if (!scope) return [];
  getRepoDirtySet(execCwd);
  return gitDirtyOrigListByScope.get(scope.scopeKey) || [];
}

function getGitCommitISO(filePath, cwd) {
  const absFile = canonicalPath(filePath);
  const cacheKey = absFile.toLowerCase();
  if (gitCommitOnlyCache.has(cacheKey)) {
    return gitCommitOnlyCache.get(cacheKey);
  }
  const execCwd = cwd || path.dirname(absFile);
  const commitMap = getRepoCommitTimeMap(execCwd, false, absFile);
  let gitIso = commitMap.get(cacheKey) || null;
  if (!gitIso && fs.existsSync(absFile)) {
    try {
      const stat = fs.statSync(absFile);
      if (stat.isDirectory()) {
        const prefix = cacheKey.endsWith(path.sep) ? cacheKey : cacheKey + path.sep;
        for (const [trackedPath, iso] of commitMap.entries()) {
          if (trackedPath.startsWith(prefix)) {
            if (!gitIso || new Date(iso) > new Date(gitIso)) {
              gitIso = iso;
            }
          }
        }
      }
    } catch (e) {}
  }
  gitCommitOnlyCache.set(cacheKey, gitIso);
  return gitIso;
}

function getGitLastModifiedISO(filePath, cwd) {
  const absFile = canonicalPath(filePath);
  const cacheKey = absFile.toLowerCase();
  if (gitModifiedCache.has(cacheKey)) {
    return gitModifiedCache.get(cacheKey);
  }

  const execCwd = cwd || path.dirname(absFile);
  let gitIso = getGitCommitISO(absFile, execCwd);

  try {
    const dirtySet = getRepoDirtySet(execCwd, absFile);
    const stat = fs.existsSync(absFile) ? fs.statSync(absFile) : null;
    if (stat) {
      let latestDirtyMtime = null;
      if (stat.isDirectory()) {
        const prefix = cacheKey.endsWith(path.sep) ? cacheKey : cacheKey + path.sep;
        for (const dirtyPath of dirtySet) {
          if (dirtyPath.startsWith(prefix) && fs.existsSync(dirtyPath)) {
            const mtime = fs.statSync(dirtyPath).mtime;
            if (!latestDirtyMtime || mtime > latestDirtyMtime) {
              latestDirtyMtime = mtime;
            }
          }
        }
      } else if (dirtySet.has(cacheKey)) {
        latestDirtyMtime = stat.mtime;
      }
      if (latestDirtyMtime) {
        const mtimeIso = latestDirtyMtime.toISOString();
        if (!gitIso || new Date(mtimeIso) > new Date(gitIso)) {
          gitModifiedCache.set(cacheKey, mtimeIso);
          return mtimeIso;
        }
      }
    }
  } catch (e) {
    // Fallback if git status fails
  }

  gitModifiedCache.set(cacheKey, gitIso);
  return gitIso;
}

function isPathDirty(filePath, execCwd) {
  const absFile = canonicalPath(filePath);
  const cacheKey = absFile.toLowerCase();
  const dirtySet = getRepoDirtySet(execCwd || path.dirname(absFile), absFile);
  if (dirtySet.has(cacheKey)) return true;
  if (fs.existsSync(absFile)) {
    try {
      const stat = fs.statSync(absFile);
      if (stat.isDirectory()) {
        const prefix = cacheKey.endsWith(path.sep) ? cacheKey : cacheKey + path.sep;
        for (const d of dirtySet) {
          if (d.startsWith(prefix)) return true;
        }
      }
    } catch (e) {}
  }
  return false;
}

function isCoModifiedInLatestCommit(conceptFilePath, resourcePath, workspaceRoot) {
  const execCwd = workspaceRoot || path.dirname(path.resolve(conceptFilePath));
  if (isPathDirty(resourcePath, execCwd)) return false;
  const scope = resolveGitScope(execCwd, resourcePath);
  if (!scope) return false;
  const { scopeKey } = scope;
  getRepoCommitTimeMap(execCwd, false, resourcePath);
  const commitMap = gitRepoCommitMapByTop.get(scopeKey);
  const commitHashMap = gitRepoCommitHashByTop.get(scopeKey);
  const commitFilesMap = gitRepoCommitFilesByTop.get(scopeKey);
  if (!commitMap || !commitHashMap || !commitFilesMap) return false;

  const absConceptKey = canonicalPath(conceptFilePath).toLowerCase();
  const absRes = canonicalPath(resourcePath);
  const absResKey = absRes.toLowerCase();

  let latestResHash = commitHashMap.get(absResKey) || null;
  if (!latestResHash && fs.existsSync(absRes)) {
    try {
      const stat = fs.statSync(absRes);
      if (stat.isDirectory()) {
        const prefix = absResKey.endsWith(path.sep) ? absResKey : absResKey + path.sep;
        let latestIso = null;
        for (const [trackedPath, iso] of commitMap.entries()) {
          if (trackedPath.startsWith(prefix)) {
            if (!latestIso || new Date(iso) > new Date(latestIso)) {
              latestIso = iso;
              latestResHash = commitHashMap.get(trackedPath) || null;
            }
          }
        }
      }
    } catch (e) {}
  }
  if (!latestResHash) return false;
  const touchedFiles = commitFilesMap.get(latestResHash);
  return Boolean(touchedFiles && touchedFiles.has(absConceptKey));
}

function getEffectiveConceptTime(conceptFilePath, rawLastModified, workspaceRoot) {
  if (!rawLastModified) return null;
  const fmDate = new Date(rawLastModified);
  if (isNaN(fmDate.getTime())) return null;

  const absConcept = canonicalPath(conceptFilePath);
  const dirtySet = getRepoDirtySet(workspaceRoot || path.dirname(absConcept));
  if (!dirtySet.has(absConcept.toLowerCase())) {
    const commitIso = getGitCommitISO(absConcept, workspaceRoot);
    if (commitIso) {
      const commitDate = new Date(commitIso);
      if (!isNaN(commitDate.getTime()) && commitDate > fmDate) {
        return commitDate;
      }
    }
  } else if (fs.existsSync(absConcept)) {
    try {
      const mtime = fs.statSync(absConcept).mtime;
      const diffMs = mtime.getTime() - fmDate.getTime();
      if (diffMs >= 0 && diffMs <= 2000) {
        return mtime;
      }
    } catch (e) {}
  }
  return fmDate;
}

function getResourceEffectiveModifiedISO(resourcePath, workspaceRoot, bundleRoot) {
  const absRes = path.resolve(resourcePath);
  if (bundleRoot && absRes.toLowerCase().endsWith('.md') && !customIsReservedBundleFile(absRes, bundleRoot)) {
    const absBundle = path.resolve(bundleRoot).toLowerCase();
    if (absRes.toLowerCase().startsWith(absBundle + path.sep) && fs.existsSync(absRes)) {
      try {
        const stat = fs.statSync(absRes);
        if (stat.isFile()) {
          const fm = customParseFrontmatter(fs.readFileSync(absRes, 'utf8'));
          const resLastMod = fm && (fm.timestamp || (fm.generated && fm.generated.at));
          if (resLastMod) {
            const fmDate = new Date(resLastMod);
            if (!isNaN(fmDate.getTime())) {
              const dirty = isPathDirty(absRes, workspaceRoot);
              if (!dirty || Math.abs(stat.mtime.getTime() - fmDate.getTime()) <= 5000) {
                const eff = getEffectiveConceptTime(absRes, resLastMod, workspaceRoot);
                if (eff) return eff.toISOString();
              }
            }
          }
        }
      } catch (e) {}
    }
  }
  return getGitLastModifiedISO(absRes, workspaceRoot);
}

  return {
    canonicalPath,
    resetGitCaches,
    getGitTopLevel,
    resolveGitScope,
    getRepoHeadSha: (scopeKey) => gitRepoHeadByTop.get(scopeKey) || null,
    getRepoCommitTimeMap,
    getRepoDirtySet,
    getRepoDirtyOrigEntries,
    getGitCommitISO,
    getGitLastModifiedISO,
    isPathDirty,
    isCoModifiedInLatestCommit,
    getEffectiveConceptTime,
    getResourceEffectiveModifiedISO
  };
}

const defaultGitDrift = createGitDriftCore();

const IGNORED_FRONTIER_EXTENSIONS = new Set([
  '.pyc', '.pyo', '.pyd', '.dll', '.exe', '.so', '.dylib',
  '.class', '.o', '.obj', '.a', '.lib', '.pdb',
  '.bin', '.rdb', '.elf', '.hex', '.uf2', '.map',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico', '.bmp', '.tiff', '.avif',
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.mp3', '.wav', '.ogg',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.pkpass',
  '.msi', '.msp', '.msu', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.ipa', '.nupkg', '.snupkg', '.whl', '.jar', '.war', '.ear',
  '.csproj', '.vbproj', '.fsproj', '.vcxproj', '.vdproj', '.sln', '.suo', '.user', '.resx', '.filters'
]);

const IGNORED_FRONTIER_FILES = new Set([
  'skills-lock.json', '.gitignore', 'license', 'readme.md',
  'agents.md', 'claude.md', 'gemini.md',
  '.cursorrules', '.windsurfrules', '.clinerules',
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'cargo.lock', 'poetry.lock', 'composer.lock', 'gemfile.lock',
  'assemblyinfo.cs', 'assemblyinfo.vb', 'globalassemblyinfo.cs'
]);

const IGNORED_FRONTIER_DIRS = new Set([
  '.git', 'node_modules', '.agents', '.claude', '.gemini', 'agent', 'docs',
  'tmp', 'temp', 'scratch', '.scratch', '.idea', '.vscode', '.superpowers', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv',
  'dist', 'build', 'coverage', '.next', 'target', 'bin', 'obj',
  'Debug', 'Release', '.nuget', 'conductor', '.conductor', '.cursor', '.windsurf', '.cline'
]);

function isBoilerplateFrontierFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  return (
    /\.(?:designer\.(?:cs|vb)|g(?:\.i)?\.cs|generated\.(?:cs|ts|js|dart)|pb\.go)$/i.test(norm) ||
    /_pb2\.py$/i.test(norm)
  );
}

function isHashedBuildAsset(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (/\.bundle\.(?:js|css)$/i.test(norm) || /\.min\.(?:js|css)$/i.test(norm)) return true;
  const m = norm.match(/(?:^|\/)assets\/([a-zA-Z0-9_.-]+?)-([a-zA-Z0-9_-]{8,})(\.(?:js|mjs|cjs|css))$/i);
  if (!m) return false;
  const hash = m[2];
  return /\d/.test(hash) || (/[a-z]/.test(hash) && /[A-Z]/.test(hash));
}

function compileGitignorePattern(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line || line.startsWith('#') || line.startsWith('!')) return null;

  const isAnchored = line.startsWith('/');
  const isDirOnly = line.endsWith('/');
  let body = line;
  if (isAnchored) body = body.slice(1);
  if (isDirOnly) body = body.slice(0, -1);
  if (!body) return null;

  let regexBody = '';
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) {
      regexBody += body[i + 1].replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (body[i + 1] === '*') {
        if (body[i + 2] === '/') {
          regexBody += '(?:[^/]+/)*';
          i += 3;
          continue;
        }
        regexBody += '.*';
        i += 2;
        continue;
      }
      regexBody += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexBody += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const closeIdx = body.indexOf(']', i + 1);
      if (closeIdx !== -1 && closeIdx > i + 1) {
        let inner = body.slice(i + 1, closeIdx);
        if (inner.startsWith('!')) inner = '^' + inner.slice(1);
        regexBody += '[' + inner + ']';
        i = closeIdx + 1;
        continue;
      }
      regexBody += '\\[';
      i += 1;
      continue;
    }
    if (/[-\\^$+?.()|{}]/.test(ch) || ch === ']') {
      regexBody += '\\' + ch;
    } else {
      regexBody += ch;
    }
    i += 1;
  }

  const prefix = isAnchored ? '^' : '(?:^|/)';
  const suffix = '(?:$|/.*$)';
  try {
    return new RegExp(prefix + regexBody + suffix);
  } catch (e) {
    return null;
  }
}

function loadGitignorePatterns(workspaceRoot) {
  const patterns = [];
  const dirsToCheck = [];
  let curr = path.resolve(workspaceRoot);
  while (curr) {
    dirsToCheck.push(curr);
    if (fs.existsSync(path.join(curr, '.git'))) break;
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  for (const dir of dirsToCheck) {
    const gitignorePath = path.join(dir, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      try {
        const content = fs.readFileSync(gitignorePath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (const line of lines) {
          const compiled = compileGitignorePattern(line);
          if (compiled) patterns.push(compiled);
        }
      } catch (e) {}
    }
  }
  return patterns;
}

function isOkfBundleDir(dirPath) {
  const idx = path.join(dirPath, 'index.md');
  if (!fs.existsSync(idx)) return false;
  try {
    const head = fs.readFileSync(idx, 'utf8').slice(0, 2000);
    const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    return !!(m && /^okf_version\s*:/m.test(m[1]));
  } catch (e) {
    return false;
  }
}

function isCoveredByResource(relPath, fullPath, documentedResources) {
  const normRel = relPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (
    documentedResources.has(path.normalize(fullPath)) ||
    documentedResources.has(normRel) ||
    documentedResources.has(path.resolve(fullPath).toLowerCase())
  ) {
    return true;
  }
  const parts = normRel.split('/');
  for (let i = 1; i < parts.length; i++) {
    if (documentedResources.has(parts.slice(0, i).join('/'))) return true;
  }
  return false;
}

function collectConceptResourceUris(fm) {
  const uris = [];
  if (!fm) return uris;
  if (fm.resource) uris.push(fm.resource);
  if (Array.isArray(fm.sources)) {
    for (const src of fm.sources) {
      const rawResource = typeof src === 'string' ? src : (src && src.resource);
      if (rawResource) uris.push(rawResource);
    }
  }
  if (fm.computation) uris.push(fm.computation);
  if (fm.executor && fm.executor.resource) uris.push(fm.executor.resource);
  if (fm.attester && fm.attester.resource) uris.push(fm.attester.resource);
  return uris;
}

function normalizeActor(actorStr) {
  if (!actorStr || typeof actorStr !== 'string') return actorStr;
  const trimmed = actorStr.trim();
  if (trimmed.startsWith('agent:')) {
    return trimmed.slice('agent:'.length);
  }
  return trimmed;
}

const ROOT_HYGIENE_FILES = new Set([
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig',
  '.nvmrc', '.node-version', '.npmrc', '.yarnrc', '.yarnrc.yml',
  '.prettierignore', '.eslintignore', '.dockerignore', '.stylelintignore',
  'license', 'license.md', 'license.txt', 'skills-lock.json',
  'agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', '.clinerules'
]);

const PLANNING_OR_SCRATCH_RE = /(?:^|\/)(?:docs\/superpowers|\.(?:superpowers|agents|claude|gemini|scratch)|scratch|scratchpad)\//i;
const OS_TEMP_PATH_RE = /(?:^|\/)(?:AppData\/Local\/Temp|private\/tmp|var\/folders)\//i;

function isRootHygieneFile(filePath, workspaceRoot = null) {
  if (!filePath || typeof filePath !== 'string') return false;
  const raw = filePath.trim();
  if (!raw) return false;
  const isAbsLike = path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw);
  if (workspaceRoot && isAbsLike) {
    const rel = path.relative(path.resolve(workspaceRoot), path.resolve(raw));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      return true;
    }
    const relNorm = rel.replace(/\\/g, '/');
    if (PLANNING_OR_SCRATCH_RE.test(relNorm)) return true;
    return ROOT_HYGIENE_FILES.has(path.basename(relNorm).toLowerCase());
  }
  const cleaned = raw.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!cleaned) return false;
  if (PLANNING_OR_SCRATCH_RE.test(cleaned)) return true;
  if (!workspaceRoot && (OS_TEMP_PATH_RE.test(cleaned) || /^\/tmp\//i.test(raw.replace(/\\/g, '/')))) {
    return true;
  }
  const base = path.basename(cleaned).toLowerCase();
  return ROOT_HYGIENE_FILES.has(base);
}

function computeTrustTier(fm) {
  if (!fm || !fm.verified) return 'unverified';
  const verifications = Array.isArray(fm.verified) ? fm.verified : [fm.verified];
  if (verifications.length === 0) return 'unverified';
  const hasValidVerifier = verifications.some(v => v && v.by);
  if (!hasValidVerifier) return 'unverified';
  const hasHuman = verifications.some(v => v && v.by && String(v.by).startsWith('human:'));
  return hasHuman ? 'human-reviewed' : 'machine-confirmed';
}

/**
 * Resolve { workspaceRoot, bundleRoot } from CLI flags, positional arguments, or default bundle paths.
 */
function resolveWorkspaceAndBundle(args = [], options = {}) {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const flags = Array.isArray(options.flags) && options.flags.length > 0 ? options.flags : ['--bundle'];
  const allowPositional = options.allowPositional !== false;
  const valueFlags = options.valueFlags instanceof Set
    ? options.valueFlags
    : new Set(Array.isArray(options.valueFlags) ? options.valueFlags : ['--bundle', '--telemetry']);
  const positionalDisabledFlags = Array.isArray(options.positionalDisabledFlags) ? options.positionalDisabledFlags : [];

  let rawBundleArg = null;
  for (const flag of flags) {
    const idx = args.indexOf(flag);
    if (idx !== -1 && args[idx + 1] !== undefined) {
      rawBundleArg = args[idx + 1];
      break;
    }
  }

  const positionalDisabled = positionalDisabledFlags.some(f => args.includes(f));
  if (!rawBundleArg && allowPositional && !positionalDisabled) {
    for (let i = 0; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i++;
        continue;
      }
      if (!args[i].startsWith('-')) {
        rawBundleArg = args[i];
        break;
      }
    }
  }

  if (rawBundleArg) {
    const candidate = path.resolve(cwd, rawBundleArg);
    let bundleRoot = candidate;
    if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'docs', 'okf'))) {
      bundleRoot = path.join(candidate, 'docs', 'okf');
    } else if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'okf'))) {
      bundleRoot = path.join(candidate, 'okf');
    }
    if (fs.existsSync(bundleRoot)) {
      const parentDir = path.dirname(bundleRoot);
      const derivedRoot = path.basename(parentDir).toLowerCase() === 'docs'
        ? path.dirname(parentDir)
        : parentDir;
      return { workspaceRoot: derivedRoot, bundleRoot };
    }
    return { workspaceRoot: cwd, bundleRoot };
  }

  let bundleRoot = path.join(cwd, 'docs', 'okf');
  if (!fs.existsSync(bundleRoot)) {
    bundleRoot = path.join(cwd, 'okf');
  }
  return { workspaceRoot: cwd, bundleRoot };
}

module.exports = {
  parseFrontmatter,
  debugLog,
  getFlagValue,
  resolveWorkspaceAndBundle,
  detectRuntimeMetadata,
  resolveTelemetryPath,
  resolveTelemetryArchivePath,
  recordTelemetry,
  getConceptBody,
  serializeFrontmatter,
  resolveResourceLocalPath,
  isLogArchiveFile,
  isReservedBundleFile,
  collectConceptResourceUris,
  normalizeActor,
  ROOT_HYGIENE_FILES,
  isRootHygieneFile,
  computeTrustTier,
  createGitDriftCore,
  ...defaultGitDrift,
  IGNORED_FRONTIER_EXTENSIONS,
  IGNORED_FRONTIER_FILES,
  IGNORED_FRONTIER_DIRS,
  isBoilerplateFrontierFile,
  isHashedBuildAsset,
  compileGitignorePattern,
  loadGitignorePatterns,
  isOkfBundleDir,
  isCoveredByResource
};
