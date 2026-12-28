const fs = require('fs');
const path = require('path');

function createBundleRemediation({ parseFrontmatter }) {
function inferWorkspaceFromPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const normP = rawPath.replace(/^["']+|["']+$/g, '').replace(/\\+/g, '/').replace(/\/+/g, '/');
  if (normP.includes('/.gemini/') || normP.includes('/AppData/Local/Temp/') || normP.startsWith('/tmp/')) {
    return null;
  }
  const okfBundleIdx = normP.search(/\/(?:docs\/)?okf(?=\/|$)/i);
  if (okfBundleIdx > 0) {
    return normP.slice(0, okfBundleIdx);
  }
  let curr = path.dirname(normP);
  for (let depth = 0; depth < 5; depth++) {
    const cleanCurr = curr.replace(/\\+/g, '/');
    const parts = cleanCurr.split('/').filter(Boolean);
    if (parts.length < 2) break;
    try {
      if (
        fs.existsSync(path.join(cleanCurr, '.git')) ||
        fs.existsSync(path.join(cleanCurr, 'docs', 'okf')) ||
        fs.existsSync(path.join(cleanCurr, 'okf'))
      ) {
        return cleanCurr;
      }
    } catch (e) {}
    const parent = path.dirname(cleanCurr).replace(/\\+/g, '/');
    if (parent === cleanCurr) break;
    curr = parent;
  }
  const parts = normP.split('/');
  if (parts.length >= 2) {
    return parts.slice(0, Math.min(parts.length - 1, 3)).join('/');
  }
  return null;
}

function walkBundleConcepts(dir, bundleRoot, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'archive') continue;
      walkBundleConcepts(fullPath, bundleRoot, results);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      if (entry.name === 'index.md' || entry.name === 'log.md') continue;
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const fm = parseFrontmatter(raw);
        if (fm) {
          const body = raw.replace(/^---[\s\S]*?---\r?\n?/, '');
          results.push({
            file: path.relative(bundleRoot, fullPath).replace(/\\/g, '/'),
            fullPath,
            frontmatter: fm,
            body,
            bodyLength: body.trim().length
          });
        }
      } catch (e) {}
    }
  }
  return results;
}

const bundleConceptsCache = new Map();
function getCachedBundleConcepts(bundleRoot) {
  const key = path.resolve(bundleRoot).toLowerCase();
  if (!bundleConceptsCache.has(key)) {
    bundleConceptsCache.set(key, walkBundleConcepts(bundleRoot, bundleRoot));
  }
  return bundleConceptsCache.get(key);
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

function isRootHygieneQueryTarget(rawTarget, workspaceDir = null) {
  if (!rawTarget || typeof rawTarget !== 'string') return false;
  const cleanedTarget = rawTarget.replace(/\s*\(repository hygiene\/config file[^)]*\)\s*$/i, '').trim();
  const parts = cleanedTarget.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every(part => {
    const isAbsLike = path.isAbsolute(part) || /^[A-Za-z]:[\\/]/.test(part);
    if (workspaceDir && isAbsLike) {
      const rel = path.relative(path.resolve(workspaceDir), path.resolve(part));
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
        return true;
      }
      const relNorm = rel.replace(/\\/g, '/');
      if (PLANNING_OR_SCRATCH_RE.test(relNorm)) return true;
      return ROOT_HYGIENE_FILES.has(path.basename(relNorm).toLowerCase());
    }
    const norm = part.replace(/\\/g, '/').replace(/^\.?\//, '');
    if (PLANNING_OR_SCRATCH_RE.test(norm)) return true;
    if (!workspaceDir && (OS_TEMP_PATH_RE.test(norm) || /^\/tmp\//i.test(part.replace(/\\/g, '/')))) {
      return true;
    }
    const base = path.basename(norm).toLowerCase();
    return ROOT_HYGIENE_FILES.has(base);
  });
}

function normalizeConceptLocalUri(rawUri, bundleWsRoot) {
  if (!rawUri || typeof rawUri !== 'string') return '';
  const trimmed = rawUri.trim();
  if (!trimmed) return '';
  if (/^(?!file:\/\/)[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(trimmed)) return '';
  if (/^(?!file:)[a-zA-Z][a-zA-Z0-9+.-]+:/i.test(trimmed)) return '';
  let local = trimmed.replace(/^file:\/\/\/?/, '').replace(/[?#].*$/, '');
  if (/%[0-9A-Fa-f]{2}/.test(local)) {
    try { local = decodeURIComponent(local); } catch (e) {}
  }
  const isAbs = path.isAbsolute(local) || /^[A-Za-z]:[\\/]/.test(local);
  if (isAbs && bundleWsRoot) {
    const rel = path.relative(path.resolve(bundleWsRoot), path.resolve(local));
    if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) {
      return rel.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    }
  }
  return local.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '').toLowerCase();
}

function isQueryMissResolvedInBundle(mode, rawTarget, workspaceDir) {
  if (!rawTarget || typeof rawTarget !== 'string') return false;
  if (mode !== 'search' && isRootHygieneQueryTarget(rawTarget, workspaceDir)) return true;
  const candidateBundleRoots = [];
  const addWorkspaceCandidates = ws => {
    if (!ws || typeof ws !== 'string') return;
    const d1 = path.join(ws, 'docs', 'okf');
    const d2 = path.join(ws, 'okf');
    if (fs.existsSync(d1)) candidateBundleRoots.push(d1);
    if (fs.existsSync(d2)) candidateBundleRoots.push(d2);
  };
  addWorkspaceCandidates(workspaceDir);

  if (mode !== 'search') {
    const firstPart = rawTarget.split(',')[0].trim();
    const inferred = inferWorkspaceFromPath(firstPart);
    if (inferred) addWorkspaceCandidates(inferred);
    if (firstPart) {
      for (const baseDir of [workspaceDir, process.cwd()].filter(Boolean)) {
        const resolved = path.resolve(baseDir, firstPart);
        if (fs.existsSync(resolved)) {
          const inferredFromResolved = inferWorkspaceFromPath(resolved);
          if (inferredFromResolved) addWorkspaceCandidates(inferredFromResolved);
        }
      }
    }
  }

  const uniqueBundles = Array.from(new Set(candidateBundleRoots.map(b => path.resolve(b))));
  if (uniqueBundles.length === 0) return false;

  for (const bRoot of uniqueBundles) {
    const concepts = getCachedBundleConcepts(bRoot);
    if (concepts.length === 0) continue;
    if (mode === 'search') {
      const qTrimmed = rawTarget.trim();
      const qLower = qTrimmed.toLowerCase();
      if (!qLower || qLower === '(search query)') continue;
      let rankSearchFn = null;
      try {
        const siblingQueryPath = path.resolve(__dirname, '..', '..', 'okf-query', 'scripts', 'query.js');
        if (fs.existsSync(siblingQueryPath)) {
          const queryMod = require(siblingQueryPath);
          if (queryMod && typeof queryMod.rankSearchMatches === 'function') {
            rankSearchFn = queryMod.rankSearchMatches;
          }
        }
      } catch (e) {}
      if (rankSearchFn) {
        const matches = rankSearchFn(concepts, qTrimmed);
        if (matches.length > 0) return true;
      } else {
        const tokens = qLower.split(/[\s_-]+/).filter(t => t.length >= 2);
        for (const c of concepts) {
          const fm = c.frontmatter || {};
          const tagsStr = Array.isArray(fm.tags) ? fm.tags.join(' ') : '';
          const blob = [c.file, fm.title || '', fm.description || '', tagsStr, c.body || ''].join(' ').toLowerCase();
          if (blob.includes(qLower) || (tokens.length >= 2 && tokens.every(tok => blob.includes(tok)))) {
            return true;
          }
        }
      }
    } else {
      const parentDir = path.dirname(bRoot);
      const bundleWsRoot = path.basename(parentDir).toLowerCase() === 'docs'
        ? path.dirname(parentDir)
        : parentDir;
      const parts = rawTarget.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length === 0) continue;
      const allMatched = parts.every(part => {
        const partCleaned = part.trim();
        const isAbsPart = path.isAbsolute(partCleaned) || /^[A-Za-z]:[\\/]/.test(partCleaned);
        let relPart = '';
        if (isAbsPart) {
          const r = path.relative(path.resolve(bundleWsRoot), path.resolve(partCleaned));
          if (r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)) {
            relPart = r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
          }
        } else {
          relPart = partCleaned.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '').toLowerCase();
        }
        const base = path.basename(partCleaned.replace(/\\/g, '/').replace(/\/+$/, '')).toLowerCase();
        if (!base) return false;
        return concepts.some(c => {
          if (path.basename(c.file).toLowerCase() === base) return true;
          const fm = c.frontmatter || {};
          const uris = [];
          if (fm.resource) uris.push(String(fm.resource));
          if (Array.isArray(fm.sources)) {
            for (const s of fm.sources) {
              const u = typeof s === 'string' ? s : (s && s.resource);
              if (u) uris.push(String(u));
            }
          }
          if (fm.computation) uris.push(String(fm.computation));
          if (fm.executor && fm.executor.resource) uris.push(String(fm.executor.resource));
          if (fm.attester && fm.attester.resource) uris.push(String(fm.attester.resource));
          return uris.some(u => {
            const uNorm = normalizeConceptLocalUri(u, bundleWsRoot);
            if (!uNorm) return false;
            if (path.basename(uNorm) === base) return true;
            return Boolean(relPart && (relPart === uNorm || relPart.startsWith(uNorm + '/')));
          });
        });
      });
      if (allMatched) return true;
    }
  }
  return false;
}

function bindSourceToConcept({ workspaceRoot, bundleRoot, filePath, conceptRelPath }) {
  const cleanRelConcept = conceptRelPath.replace(/^\/+/, '');
  const candidate1 = path.resolve(bundleRoot, cleanRelConcept);
  const candidate2 = path.resolve(workspaceRoot, conceptRelPath);
  const targetConceptPath = fs.existsSync(candidate1) ? candidate1 : candidate2;
  if (!fs.existsSync(targetConceptPath)) {
    throw new Error(`Concept file not found: ${conceptRelPath}`);
  }

  const absFile = path.resolve(workspaceRoot, filePath);
  const normalizedRelFile = path.relative(workspaceRoot, absFile).replace(/\\/g, '/');
  const raw = fs.readFileSync(targetConceptPath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    throw new Error(`Concept file lacks valid YAML frontmatter: ${conceptRelPath}`);
  }

  const fm = parseFrontmatter(raw);
  const existingUris = new Set();
  if (fm.resource) existingUris.add(String(fm.resource).replace(/^file:\/\/\/?/, '').replace(/\\/g, '/').toLowerCase());
  if (Array.isArray(fm.sources)) {
    for (const s of fm.sources) {
      const u = typeof s === 'string' ? s : (s && s.resource);
      if (u) existingUris.add(String(u).replace(/^file:\/\/\/?/, '').replace(/\\/g, '/').toLowerCase());
    }
  }

  if (existingUris.has(normalizedRelFile.toLowerCase())) {
    return {
      success: true,
      bound: false,
      alreadyBound: true,
      file: normalizedRelFile,
      concept: path.relative(bundleRoot, targetConceptPath).replace(/\\/g, '/')
    };
  }

  let fmLines = fmMatch[1].split(/\r?\n/);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();

  // Update generated.at or timestamp if present
  for (let i = 0; i < fmLines.length; i++) {
    if (/^\s+at:\s*/.test(fmLines[i])) {
      fmLines[i] = fmLines[i].replace(/^(\s+at:\s*).*/, `$1${nowIso}`);
    } else if (/^timestamp:\s*/.test(fmLines[i])) {
      fmLines[i] = `timestamp: ${nowIso}`;
    }
  }

  const sourcesLineIdx = fmLines.findIndex(l => /^sources:\s*$/.test(l.trim()) || /^sources:\s*\[/.test(l.trim()));
  if (sourcesLineIdx !== -1) {
    if (/^sources:\s*\[.*\]$/.test(fmLines[sourcesLineIdx].trim())) {
      const existingArr = Array.isArray(fm.sources) ? fm.sources : [];
      existingArr.push(normalizedRelFile);
      fmLines.splice(
        sourcesLineIdx,
        1,
        'sources:',
        ...existingArr.map(item => `  - ${typeof item === 'string' ? item : item.resource}`)
      );
    } else {
      let insertAt = sourcesLineIdx + 1;
      while (insertAt < fmLines.length && (/^\s+-/.test(fmLines[insertAt]) || /^\s+[a-zA-Z0-9_]+:/.test(fmLines[insertAt]))) {
        insertAt++;
      }
      fmLines.splice(insertAt, 0, `  - ${normalizedRelFile}`);
    }
  } else {
    fmLines.push('sources:', `  - ${normalizedRelFile}`);
  }

  const newFrontmatterBlock = `---${eol}${fmLines.join(eol)}${eol}---`;
  const updatedContent = raw.replace(/^---\r?\n[\s\S]*?\r?\n---/, newFrontmatterBlock);
  fs.writeFileSync(targetConceptPath, updatedContent, 'utf8');
  try {
    fs.utimesSync(targetConceptPath, nowDate, nowDate);
  } catch (e) {}

  return {
    success: true,
    bound: true,
    file: normalizedRelFile,
    concept: path.relative(bundleRoot, targetConceptPath).replace(/\\/g, '/')
  };
}
  return {
    inferWorkspaceFromPath,
    walkBundleConcepts,
    bundleConceptsCache,
    getCachedBundleConcepts,
    ROOT_HYGIENE_FILES,
    isRootHygieneQueryTarget,
    isQueryMissResolvedInBundle,
    bindSourceToConcept
  };
}

module.exports = { createBundleRemediation };
