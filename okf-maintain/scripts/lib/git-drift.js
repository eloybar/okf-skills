const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync: defaultExecFileSync } = require('child_process');

function createGitDrift({ parseFrontmatter, isReservedBundleFile, execFileSync = defaultExecFileSync }) {
const { createGitDriftCore } = require('./okf-core.js');
const {
  canonicalPath,
  resetGitCaches,
  getGitTopLevel,
  resolveGitScope,
  getRepoHeadSha,
  getRepoCommitTimeMap,
  getRepoDirtySet,
  getRepoDirtyOrigEntries,
  getGitCommitISO,
  getGitLastModifiedISO,
  isPathDirty,
  isCoModifiedInLatestCommit,
  getEffectiveConceptTime,
  getResourceEffectiveModifiedISO
} = createGitDriftCore({ execFileSync, parseFrontmatter, isReservedBundleFile });

const gitHeadTreeSetByScope = new Map();

function getRepoHeadTreeSet(execCwd, targetFile = null, forceRefresh = false) {
  const scope = resolveGitScope(execCwd, targetFile);
  if (!scope) return null;
  const { topLevel, scopeKey, relPathspec } = scope;
  const knownHead = getRepoHeadSha(scopeKey);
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
