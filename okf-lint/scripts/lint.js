const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const https = require('https');
const os = require('os');

// === BEGIN OKF SHARED TELEMETRY CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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

function recordTelemetry(entry, args = []) {
  const telPath = resolveTelemetryPath(args);
  if (!telPath) return;
  try {
    const dir = path.dirname(telPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload = {
      timestamp: new Date().toISOString(),
      ...entry
    };
    fs.appendFileSync(telPath, JSON.stringify(payload) + '\n', 'utf8');
  } catch (e) {}
}
// === END OKF SHARED TELEMETRY CORE ===

// === BEGIN OKF SHARED FRONTMATTER CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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
// === END OKF SHARED FRONTMATTER CORE ===

function stripCodeFromBody(content) {
  return content
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]+`/g, '');
}

function extractLinks(content) {
  const stripped = content
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*\]\([^`\r\n]*`/g, '');

  const links = [];
  const linkRe = /\[([^\]]*)\]\(([^)\s]+\.md)(?:#[A-Za-z0-9_\-]*)?\)/g;
  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    links.push({
      label: match[1].replace(/`/g, '').trim(),
      target: match[2]
    });
  }
  return links;
}

function extractFootnoteRefs(content) {
  const stripped = stripCodeFromBody(content);
  const refs = new Set();
  const fnRe = /\[\^([A-Za-z0-9_-]+)\](?!:)/g;
  let match;
  while ((match = fnRe.exec(stripped)) !== null) {
    refs.add(match[1]);
  }
  return Array.from(refs);
}

// === BEGIN OKF SHARED GIT DRIFT CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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
  if (bundleRoot && absRes.toLowerCase().endsWith('.md') && !isReservedBundleFile(absRes, bundleRoot)) {
    const absBundle = path.resolve(bundleRoot).toLowerCase();
    if (absRes.toLowerCase().startsWith(absBundle + path.sep) && fs.existsSync(absRes)) {
      try {
        const stat = fs.statSync(absRes);
        if (stat.isFile()) {
          const fm = parseFrontmatter(fs.readFileSync(absRes, 'utf8'));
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
// === END OKF SHARED GIT DRIFT CORE ===

function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  let rawBundleArg = (bundleIdx !== -1 && args[bundleIdx + 1]) ? args[bundleIdx + 1] : null;
  if (!rawBundleArg) {
    const valueFlags = new Set(['--bundle', '--telemetry']);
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

// === BEGIN OKF SHARED RESOURCE PATH CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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
    const bundleCandidate = path.normalize(path.join(bundleRoot, localPath.slice(1)));
    if (fs.existsSync(bundleCandidate)) return bundleCandidate;
    const workspaceCandidate = path.normalize(path.join(workspaceRoot, localPath.slice(1)));
    if (fs.existsSync(workspaceCandidate)) return workspaceCandidate;
  }
  if (path.isAbsolute(localPath)) {
    const absNorm = path.normalize(localPath);
    if (fs.existsSync(absNorm)) return absNorm;
    const stripped = localPath.replace(/^[\/\\]+/, '');
    const relCandidate = path.normalize(path.join(workspaceRoot, stripped));
    if (fs.existsSync(relCandidate)) return relCandidate;
    return absNorm;
  }
  if (bundleRoot) {
    const bundleRelCandidate = path.normalize(path.join(bundleRoot, localPath));
    if (fs.existsSync(bundleRelCandidate) && !fs.existsSync(path.join(workspaceRoot, localPath))) {
      return bundleRelCandidate;
    }
  }
  return path.normalize(path.join(workspaceRoot, localPath));
}
// === END OKF SHARED RESOURCE PATH CORE ===

function isReservedBundleFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  const absFile = path.resolve(filePath).toLowerCase();
  const absBundle = path.resolve(bundleRoot).toLowerCase();
  if (!absFile.startsWith(absBundle + path.sep)) return false;
  const base = path.basename(absFile);
  return base === 'log.md' || base === 'index.md' || base === 'viz.html';
}

const FRONTIER_EXTENSIONS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php',
  '.sql', '.graphql', '.gql', '.proto', '.sh', '.ps1',
  '.vue', '.svelte'
]);

const VALID_STATUSES = new Set(['draft', 'stable', 'deprecated']);

function scanAndLint(dir, bundleRoot, workspaceRoot, checkDrift, strictLinks = false, results = { errors: [], warnings: [], filesChecked: 0, documentedResources: new Set() }) {
  if (!results.documentedResources) {
    results.documentedResources = new Set();
  }
  if (!fs.existsSync(dir)) return results;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      scanAndLint(fullPath, bundleRoot, workspaceRoot, checkDrift, strictLinks, results);
    } else if (stat.isFile() && file.endsWith('.md')) {
      // Reserved files validation (§8, §9, §11)
      if (file === 'index.md') {
        const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
        const content = fs.readFileSync(fullPath, 'utf8');
        const isRoot = path.resolve(fullPath) === path.resolve(path.join(bundleRoot, 'index.md'));
        const fm = parseFrontmatter(content);
        if (fm) {
          if (!isRoot) {
            results.errors.push(`[${relativePath}] Error: Only the bundle-root index.md may contain frontmatter (§8, §12).`);
          } else {
            const keys = Object.keys(fm);
            for (const k of keys) {
              if (k !== 'okf_version') {
                results.warnings.push(`[${relativePath}] Warning: Bundle-root index.md should only carry 'okf_version' frontmatter key (§12). Found '${k}'.`);
              }
            }
          }
        }
        continue;
      }
      if (file === 'log.md') {
        const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.startsWith('## ')) {
            const dateStr = line.slice(3).trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
              results.warnings.push(`[${relativePath}:${i + 1}] Warning: Log date heading '${line}' does not use standard ISO 8601 YYYY-MM-DD form (§9). Run okf-upgrade to normalize.`);
            }
          }
        }
        continue;
      }

      results.filesChecked++;
      const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
      const content = fs.readFileSync(fullPath, 'utf8');
      const fm = parseFrontmatter(content);

      // 1. Conformance check (§11)
      if (!fm) {
        results.errors.push(`[${relativePath}] Error: Missing or unparseable YAML frontmatter block.`);
        continue;
      }
      if (!fm.type) {
        results.errors.push(`[${relativePath}] Error: YAML frontmatter missing 'type' key.`);
      }

      // 1b. Lifecycle status validation (§5.4)
      if (fm.status && !VALID_STATUSES.has(String(fm.status).toLowerCase())) {
        results.warnings.push(`[${relativePath}] Warning: Non-standard 'status: ${fm.status}' (§5.4 expects draft, stable, or deprecated).`);
      }

      // 1c. Actor format checks (§5.1, §7)
      if (fm.generated && fm.generated.by && typeof fm.generated.by === 'string') {
        if (fm.generated.by.startsWith('agent:')) {
          results.warnings.push(`[${relativePath}] Warning: 'generated.by' uses non-standard '${fm.generated.by}'. OKF v0.2 actor convention (§7) uses <producer>/<version> for agents (without 'agent:' prefix), human:<id>, or process:<id>. Run okf-upgrade to normalize.`);
        }
      }
      if (fm.verified) {
        const verifiers = Array.isArray(fm.verified) ? fm.verified : [fm.verified];
        verifiers.forEach(v => {
          if (v && typeof v.by === 'string' && v.by.startsWith('agent:')) {
            results.warnings.push(`[${relativePath}] Warning: 'verified.by' uses non-standard '${v.by}'. OKF v0.2 actor convention (§7) uses <producer>/<version> for agents (without 'agent:' prefix), human:<id>, or process:<id>. Run okf-maintain --upgrade to normalize.`);
          }
        });
      }

      // 1d. Provenance sources & footnote attribution checks (§5.1)
      const definedSourceIds = new Set();
      if (Array.isArray(fm.sources)) {
        fm.sources.forEach((src, idx) => {
          if (src && typeof src === 'object') {
            if (!src.resource) {
              results.warnings.push(`[${relativePath}] Warning: 'sources[${idx}]' is missing required 'resource' field (§5.1).`);
            }
            if (src.id) {
              definedSourceIds.add(String(src.id));
            }
            if (typeof src.author === 'string' && src.author.startsWith('agent:')) {
              results.warnings.push(`[${relativePath}] Warning: 'sources[${idx}].author' uses non-standard '${src.author}'. OKF v0.2 actor convention (§7) uses <producer>/<version> without 'agent:' prefix. Run okf-upgrade to normalize.`);
            }
          }
        });
      }
      const footnoteRefs = extractFootnoteRefs(content);
      for (const fnId of footnoteRefs) {
        if (!definedSourceIds.has(fnId)) {
          results.warnings.push(`[${relativePath}] Warning: Body references footnote '[^${fnId}]' which is not defined in 'sources[].id' (§5.1).`);
        }
      }

      // 2. Link Integrity check (§6.1)
      const links = extractLinks(content);
      for (const link of links) {
        let targetPath;
        if (link.target.startsWith('/')) {
          targetPath = path.join(bundleRoot, link.target.slice(1));
        } else {
          targetPath = path.join(path.dirname(fullPath), link.target);
        }
        if (!fs.existsSync(targetPath)) {
          if (strictLinks) {
            results.errors.push(`[${relativePath}] Error: Broken concept link to '${link.target}'. Target does not exist.`);
          } else {
            results.warnings.push(`[${relativePath}] Warning: Broken concept link to '${link.target}'. Target does not exist. (OKF v0.2 §6.1 tolerates broken links; use --strict-links to fail build)`);
          }
        }

        // 2b. Refer by Name check: flag bare paths/URLs as warnings
        const labelLower = link.label.toLowerCase();
        const targetName = path.basename(link.target).toLowerCase();
        const isBare = !link.label ||
                       labelLower === targetName ||
                       labelLower === link.target.toLowerCase() ||
                       labelLower.endsWith('.md') ||
                       labelLower.startsWith('/') ||
                       /^https?:\/\//i.test(link.label);
        
        if (isBare) {
          results.warnings.push(`[${relativePath}] Warning: Bare or non-descriptive link label '${link.label}' used for target '${link.target}'. Prefer using a descriptive name label (e.g. [Database Ingestion](/concepts/db-ingestion.md)).`);
        }
      }

      // 3. Concept Drift check & Documented Resource tracking (§6.2 & §10.2)
      const isDeprecated = fm.status === 'deprecated' || relativePath.startsWith('archive/');
      const lastModified = fm.timestamp || (fm.generated && fm.generated.at);
      const resourcesToCheck = [];
      if (fm.resource) {
        const localRes = resolveResourceLocalPath(fm.resource, workspaceRoot, bundleRoot);
        if (localRes) {
          resourcesToCheck.push({ path: fm.resource, label: `Resource file '${path.basename(localRes)}'`, checkExists: true });
        }
      }
      if (Array.isArray(fm.sources)) {
        fm.sources.forEach((src, idx) => {
          const rawResource = typeof src === 'string' ? src : (src && src.resource);
          const localSrc = resolveResourceLocalPath(rawResource, workspaceRoot, bundleRoot);
          if (localSrc) {
            const label = (src && typeof src === 'object' && src.title) ? `Source '${src.title}'` : `Source resource [${idx}]`;
            resourcesToCheck.push({ path: rawResource, label, checkExists: true });
          }
        });
      }
      if (fm.computation) {
        const localComp = resolveResourceLocalPath(fm.computation, workspaceRoot, bundleRoot);
        if (localComp) {
          resourcesToCheck.push({ path: fm.computation, label: `Computation file '${path.basename(localComp)}'` });
        }
      }
      if (fm.executor && fm.executor.resource) {
        const localExec = resolveResourceLocalPath(fm.executor.resource, workspaceRoot, bundleRoot);
        if (localExec) {
          resourcesToCheck.push({ path: fm.executor.resource, label: `Executor file '${path.basename(localExec)}'` });
        }
      }
      if (fm.attester && fm.attester.resource) {
        const localAtt = resolveResourceLocalPath(fm.attester.resource, workspaceRoot, bundleRoot);
        if (localAtt) {
          resourcesToCheck.push({ path: fm.attester.resource, label: `Attester file '${path.basename(localAtt)}'` });
        }
      }

      const deduplicatedResources = [];
      const seenResolvedPaths = new Set();
      for (const item of resourcesToCheck) {
        const resolvedBound = resolveResourceLocalPath(item.path, workspaceRoot, bundleRoot);
        if (resolvedBound) {
          const normKey = path.resolve(resolvedBound).toLowerCase();
          if (seenResolvedPaths.has(normKey)) continue;
          seenResolvedPaths.add(normKey);
          deduplicatedResources.push({ ...item, resolvedBound });
          results.documentedResources.add(path.relative(workspaceRoot, resolvedBound).replace(/\\/g, '/').toLowerCase());
          results.documentedResources.add(normKey);
          if (!isDeprecated && item.checkExists && !fs.existsSync(resolvedBound)) {
            const relMissing = path.relative(workspaceRoot, resolvedBound).replace(/\\/g, '/');
            results.warnings.push(`[${relativePath}] Warning: Missing local resource. ${item.label} ('${relMissing}') does not exist on disk. Update concept bindings or run okf-prune.`);
          }
        }
      }

      if (checkDrift && lastModified && !isDeprecated) {
        const effectiveConceptTime = getEffectiveConceptTime(fullPath, lastModified, workspaceRoot);
        const declaredConceptTime = new Date(lastModified);
        for (const res of deduplicatedResources) {
          const resolvedPath = res.resolvedBound;
          if (resolvedPath && fs.existsSync(resolvedPath) && effectiveConceptTime && !isReservedBundleFile(resolvedPath, bundleRoot)) {
            if (isCoModifiedInLatestCommit(fullPath, resolvedPath, workspaceRoot)) {
              continue;
            }
            const gitTimeStr = getResourceEffectiveModifiedISO(resolvedPath, workspaceRoot, bundleRoot);
            if (gitTimeStr) {
              const gitTime = new Date(gitTimeStr);
              if (gitTime > effectiveConceptTime) {
                results.warnings.push(`[${relativePath}] Warning: Concept drift detected. ${res.label} was modified on ${gitTime.toISOString()} but the concept's timestamp/generated.at is ${declaredConceptTime.toISOString()}. Run okf-maintain to sync.`);
              }
            }
          }
        }
      }

      // 3b. Freshness / Stale After check (OKF v0.2 §5.5)
      if (fm.stale_after && !isDeprecated) {
        const staleDate = new Date(fm.stale_after);
        if (!isNaN(staleDate.getTime()) && Date.now() >= staleDate.getTime()) {
          results.warnings.push(`[${relativePath}] Warning: Concept is stale. 'stale_after' threshold (${staleDate.toISOString()}) has passed. Concept requires re-verification.`);
        }
      }

      // 4. Attested Computation checks (§10.2 & §10.3)
      if (fm.type === 'Attested Computation') {
        if (!fm.runtime) {
          results.errors.push(`[${relativePath}] Error: Attested Computation missing 'runtime' key.`);
        }
        const hasBodyComputationHeading = /^#+\s+Computation\b/im.test(stripCodeFromBody(content));
        if (!fm.computation && !hasBodyComputationHeading && !isDeprecated) {
          results.warnings.push(`[${relativePath}] Warning: Attested Computation provides neither a frontmatter 'computation' file path nor a '# Computation' section in the body (§10.3).`);
        }
        if (fm.computation) {
          const compPath = resolveResourceLocalPath(fm.computation, workspaceRoot, bundleRoot);
          if (compPath && !fs.existsSync(compPath)) {
            results.errors.push(`[${relativePath}] Error: Attested Computation 'computation' resource file '${fm.computation}' not found.`);
          }
        }
        if (fm.executor && fm.executor.resource) {
          const execPath = resolveResourceLocalPath(fm.executor.resource, workspaceRoot, bundleRoot);
          if (execPath && !fs.existsSync(execPath)) {
            results.errors.push(`[${relativePath}] Error: Executor resource file '${fm.executor.resource}' not found.`);
          }
        }
        if (fm.attester && fm.attester.resource) {
          const attestPath = resolveResourceLocalPath(fm.attester.resource, workspaceRoot, bundleRoot);
          if (attestPath && !fs.existsSync(attestPath)) {
            results.errors.push(`[${relativePath}] Error: Attester resource file '${fm.attester.resource}' not found.`);
          }
        }
      }
    }
  }

  // Root-level check for modified/added unmapped frontier code files when --drift is enabled
  if (checkDrift && path.resolve(dir) === path.resolve(bundleRoot)) {
    try {
      const origDirtyPaths = getRepoDirtyOrigEntries(workspaceRoot);
      const ignoredTopDirs = new Set([
        '.git', 'node_modules', '.agents', '.claude', '.gemini', 'agent', 'docs',
        'tmp', 'temp', 'scratch', '.scratch', '.idea', '.vscode', '.superpowers', '__pycache__',
        '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv',
        'dist', 'build', 'coverage', '.next', 'target', 'bin', 'obj'
      ]);
      const canonicalWorkspace = canonicalPath(workspaceRoot);
      const bundleRelNorm = path.relative(canonicalWorkspace, canonicalPath(bundleRoot)).replace(/\\/g, '/').toLowerCase();

      for (const absDirty of origDirtyPaths) {
        const relToWorkspace = path.relative(canonicalWorkspace, canonicalPath(absDirty));
        if (!relToWorkspace || relToWorkspace.startsWith('..') || path.isAbsolute(relToWorkspace)) continue;

        const relDirtyPath = relToWorkspace.replace(/\\/g, '/');
        const relDirtyLower = relDirtyPath.toLowerCase();

        const pathSegs = relDirtyPath.split('/');
        const topSeg = pathSegs[0];
        if (pathSegs.some(seg => ignoredTopDirs.has(seg))) continue;
        if (
          pathSegs.some(seg => seg.toLowerCase() === 'assets' || seg.toLowerCase() === 'chunks' || seg.toLowerCase() === 'bundles') &&
          /^.+[-.][A-Za-z0-9_-]{7,16}\.(?:[cm]?js|css)$/.test(path.basename(relDirtyPath))
        ) {
          continue;
        }
        if (fs.existsSync(path.join(workspaceRoot, topSeg, '.git'))) continue;
        if (bundleRelNorm && (relDirtyLower === bundleRelNorm || relDirtyLower.startsWith(bundleRelNorm + '/'))) continue;

        const ext = path.extname(relDirtyPath).toLowerCase();
        if (!FRONTIER_EXTENSIONS.has(ext)) continue;

        if (!fs.existsSync(absDirty) || !fs.statSync(absDirty).isFile()) continue;

        const absDirtyLower = absDirty.toLowerCase();
        let isBound = results.documentedResources.has(relDirtyLower) || results.documentedResources.has(absDirtyLower);
        if (!isBound) {
          for (const docEntry of results.documentedResources) {
            if (relDirtyLower.startsWith(docEntry + '/') || absDirtyLower.startsWith(docEntry + path.sep)) {
              isBound = true;
              break;
            }
          }
        }

        if (!isBound) {
          results.warnings.push(
            `[Drift Warning] Modified workspace file '${relDirtyPath}' is not bound to any OKF concept's 'resource' or 'sources' frontmatter (currently in '## Not yet specified'). Update or create a concept to document this change.`
          );
        }
      }
    } catch (e) {
      // Ignore git status errors in non-git workspaces
    }
  }

  return results;
}

const INSTALLED_VERSION = '1.8.3';

function compareVersions(v1, v2) {
  const parts1 = v1.split('.').map(Number);
  const parts2 = v2.split('.').map(Number);
  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const p1 = parts1[i] || 0;
    const p2 = parts2[i] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
}

function printVersionWarning(latestVersion) {
  console.warn(`\n[okf-lint] ⚠️ Warning: Your installed OKF skills (v${INSTALLED_VERSION}) are out of date.`);
  console.warn(`Latest version on GitHub is v${latestVersion}.`);
  console.warn(`To update, please run the installer script:`);
  console.warn(`  Windows (PowerShell): powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Agent All`);
  console.warn(`  macOS/Linux (Bash):   bash ./install.sh`);
  console.warn(`----------------------------------------\n`);
}

function checkSkillsVersion() {
  return new Promise((resolve) => {
    const cachePath = path.join(os.homedir(), '.okf-skills-version-cache.json');
    let cache = { lastChecked: 0, latestVersion: INSTALLED_VERSION };
    
    try {
      if (fs.existsSync(cachePath)) {
        cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      }
    } catch (e) {}

    const oneDayMs = 24 * 60 * 60 * 1000;
    if (Date.now() - cache.lastChecked < oneDayMs) {
      if (compareVersions(cache.latestVersion, INSTALLED_VERSION) > 0) {
        printVersionWarning(cache.latestVersion);
      }
      return resolve();
    }

    // Fetch latest version from GitHub package.json
    const url = 'https://raw.githubusercontent.com/eloybar/okf-skills/main/package.json';
    const req = https.get(url, { timeout: 1500 }, (res) => {
      if (res.statusCode !== 200) {
        return resolve();
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let latestVersion = null;
        try {
          const pkg = JSON.parse(data);
          if (pkg && pkg.version) latestVersion = pkg.version;
        } catch (e) {
          const match = data.match(/"version":\s*"([0-9.]+)"/) || data.match(/version:\s*([0-9.]+)/);
          if (match) latestVersion = match[1].trim();
        }
        cache.lastChecked = Date.now();
        if (latestVersion) {
          cache.latestVersion = latestVersion;
          if (compareVersions(latestVersion, INSTALLED_VERSION) > 0) {
            printVersionWarning(latestVersion);
          }
        }
        try {
          fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');
        } catch (e) {}
        resolve();
      });
    });

    req.on('error', () => {
      resolve();
    });

    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
  });
}

function printHelp() {
  console.log(`
OKF Lint (v0.2) — Static Conformance, Link Integrity & Concept Drift Analyzer
Usage: node okf-lint/scripts/lint.js [options]

Options:
  --drift                Enable Git commit + uncommitted working-tree concept drift and unmapped file checks.
  --strict-links         Treat broken internal concept links as hard errors instead of warnings (§6.1).
  --bundle <path>        Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --json                 Output structured JSON report.
  -h, --help             Show this help message and exit.
`);
}

async function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const outputJson = args.includes('--json');
  if (!outputJson && process.env.OKF_INTERNAL_CALL !== '1') {
    await checkSkillsVersion();
  }
  const checkDrift = args.includes('--drift');
  const strictLinks = args.includes('--strict-links') || args.includes('--strict');
  
  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    if (outputJson) {
      console.log(JSON.stringify({ success: false, error: `OKF bundle not found in docs/okf or okf. Checked path: ${bundleRoot}` }, null, 2));
    } else {
      console.error(`Error: OKF bundle not found in docs/okf or okf. Checked path: ${bundleRoot}`);
    }
    process.exit(1);
  }

  if (!outputJson) {
    console.log(`Starting OKF Linting in: ${bundleRoot}`);
    if (checkDrift) {
      console.log(`Git-based concept drift analysis enabled (--drift)`);
    }
    if (strictLinks) {
      console.log(`Strict link integrity enabled (--strict-links)`);
    }
    console.log(`----------------------------------------`);
  }

  const results = scanAndLint(bundleRoot, bundleRoot, workspaceRoot, checkDrift, strictLinks);

  const TARGET_STEERING_VERSION = '1.8.3';
  // Check steering notice files for outdated templates across all supported agents
  const steeringFilesToCheck = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.windsurfrules', '.clinerules', 'GEMINI.md'];
  for (const sName of steeringFilesToCheck) {
    const sPath = path.join(workspaceRoot, sName);
    if (fs.existsSync(sPath)) {
      try {
        const steeringContent = fs.readFileSync(sPath, 'utf8');
        if (steeringContent.includes('Knowledge Bundle') ||
            steeringContent.includes('okf-maintain') ||
            steeringContent.includes('okf-steering-version') ||
            steeringContent.includes('Open Knowledge Format') ||
            steeringContent.includes('Steering Notice')) {
          const versionMatch = steeringContent.match(/<!-- okf-steering-version:\s*([0-9.]+)\s*-->/);
          let isOutdated = false;

          if (versionMatch) {
            const steeringVersion = versionMatch[1].trim();
            if (compareVersions(steeringVersion, TARGET_STEERING_VERSION) < 0) {
              isOutdated = true;
            }
          } else {
            isOutdated = true;
          }

          if (!steeringContent.includes('Pre-Completion Verification Gate') ||
              !steeringContent.includes('Pre-Work Grounding Gate') ||
              !steeringContent.includes('Model-Tier Routing')) {
            isOutdated = true;
          }

          if (isOutdated) {
            results.warnings.push(`[${sName}] Warning: Steering notice appears to be outdated or missing the Pre-Work Gate / Pre-Completion Gate / version tag (expected version ${TARGET_STEERING_VERSION}). Run okf-maintain to sync.`);
          }
        }
      } catch (e) {}
    }
  }

  const durationMs = Date.now() - startTime;
  const driftCount = results.warnings.filter(w => w.includes('Concept drift detected') || w.includes('[Drift Warning]')).length;
  const anomalies = [];
  if (durationMs > (checkDrift ? 4000 : 2000)) anomalies.push('slow_exec');
  if (results.errors.length > 0) anomalies.push('lint_error');
  recordTelemetry({
    skill: 'okf-lint',
    workspaceRoot,
    checkDrift,
    filesChecked: results.filesChecked,
    errorsCount: results.errors.length,
    warningsCount: results.warnings.length,
    driftCount,
    durationMs,
    anomalies
  }, args);

  if (outputJson) {
    const jsonOutput = {
      success: results.errors.length === 0,
      bundleRoot,
      filesChecked: results.filesChecked,
      errors: results.errors,
      warnings: results.warnings,
      driftCount,
      staleCount: results.warnings.filter(w => w.includes('Concept is stale')).length
    };
    console.log(JSON.stringify(jsonOutput, null, 2));
    process.exit(results.errors.length === 0 ? 0 : 1);
  }

  console.log(`Files checked: ${results.filesChecked}`);
  console.log(`Errors found:  ${results.errors.length}`);
  console.log(`Warnings:      ${results.warnings.length}`);
  console.log(`----------------------------------------`);

  if (results.warnings.length > 0) {
    console.log(`Warnings:`);
    results.warnings.forEach(w => console.log(`  ${w}`));
    console.log(`----------------------------------------`);
  }

  if (results.errors.length > 0) {
    console.log(`Errors (Build Failure):`);
    results.errors.forEach(e => console.error(`  ${e}`));
    console.log(`----------------------------------------`);
    process.exit(1);
  }

  console.log(`OKF Linting Passed Successfully! 🎉`);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  scanAndLint,
  resetGitCaches,
  compareVersions,
  getRepoCommitTimeMap,
  recordTelemetry
};
