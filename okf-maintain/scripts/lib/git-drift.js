const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync: defaultExecFileSync } = require('child_process');

function createGitDrift({ parseFrontmatter, isReservedBundleFile, execFileSync = defaultExecFileSync }) {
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

const gitHeadTreeSetByScope = new Map();

function getRepoHeadTreeSet(execCwd, targetFile = null, forceRefresh = false) {
  const scope = resolveGitScope(execCwd, targetFile);
  if (!scope) return null;
  const { topLevel, scopeKey, relPathspec } = scope;
  const knownHead = gitRepoHeadByTop.get(scopeKey) || null;
  if (!forceRefresh && gitHeadTreeSetByScope.has(scopeKey)) {
    const cached = gitHeadTreeSetByScope.get(scopeKey);
    if (!knownHead || cached.headSha === knownHead) {
      return cached.headSet;
    }
  }
  try {
    const lsArgs = ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'HEAD'];
    if (relPathspec) lsArgs.push('--', relPathspec);
    const out = execFileSync('git', lsArgs, {
      cwd: topLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024
    });
    const headSet = new Set();
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const cleaned = line.replace(/^"|"$/g, '');
      headSet.add(path.resolve(topLevel, cleaned).toLowerCase());
    }
    gitHeadTreeSetByScope.set(scopeKey, { headSha: knownHead, headSet });
    return headSet;
  } catch (e) {
    return null;
  }
}

function extractSemanticSignature(rawContent) {
  const norm = String(rawContent || '').replace(/\r\n/g, '\n');
  const match = norm.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  const body = match ? norm.slice(match[0].length).trim() : norm.trim();
  const fm = parseFrontmatter(norm);
  let fmJson = '';
  if (fm && typeof fm === 'object') {
    const cleaned = {};
    for (const k of Object.keys(fm).sort()) {
      if (k === 'generated' || k === 'timestamp') continue;
      cleaned[k] = fm[k];
    }
    fmJson = JSON.stringify(cleaned);
  }
  return { body, fmJson };
}

function hasConceptSemanticEdit(conceptFilePath, workspaceRoot, options = {}) {
  const absConcept = canonicalPath(conceptFilePath);
  if (!fs.existsSync(absConcept)) return false;
  if (options && options.useCachedDirtySet) {
    const absConceptKey = absConcept.toLowerCase();
    const dirtySet = getRepoDirtySet(workspaceRoot, absConcept);
    if (!dirtySet.has(absConceptKey)) {
      const headTreeSet = getRepoHeadTreeSet(workspaceRoot, absConcept);
      if (headTreeSet && headTreeSet.has(absConceptKey)) {
        return false;
      }
    }
  }
  const topLevel = getGitTopLevel(workspaceRoot);
  if (!topLevel) return true; // Non-git repository: no HEAD baseline to compare against

  const gitRel = path.relative(canonicalPath(topLevel), absConcept).replace(/\\/g, '/');
  if (!gitRel || gitRel.startsWith('..')) return true;

  let headContent = null;
  try {
    headContent = execFileSync('git', ['show', `HEAD:${gitRel}`], {
      cwd: topLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch (e) {
    // Untracked/newly created concept (not yet in HEAD) counts as edited
    return true;
  }

  let diskContent = '';
  try {
    diskContent = fs.readFileSync(absConcept, 'utf8');
  } catch (e) {
    return false;
  }

  const headSig = extractSemanticSignature(headContent);
  const diskSig = extractSemanticSignature(diskContent);
  return diskSig.body !== headSig.body || diskSig.fmJson !== headSig.fmJson;
}

  function clearAllGitCaches() {
    resetGitCaches();
    gitHeadTreeSetByScope.clear();
  }

  return {
    resetGitCaches: clearAllGitCaches,
    getGitTopLevel,
    resolveGitScope,
    getRepoCommitTimeMap,
    getRepoDirtySet,
    getGitCommitISO,
    getGitLastModifiedISO,
    isPathDirty,
    isCoModifiedInLatestCommit,
    getEffectiveConceptTime,
    getResourceEffectiveModifiedISO,
    getRepoHeadTreeSet,
    hasConceptSemanticEdit
  };
}

module.exports = { createGitDrift };
