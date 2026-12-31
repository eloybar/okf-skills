const fs = require('fs');
const path = require('path');

const { isRootHygieneFile, resolveResourceLocalPath } = require('./okf-core.js');

const GIT_HYGIENE_FILES = new Set(['.gitignore', '.gitattributes', '.gitmodules']);

function normalizeComparablePath(p) {
  if (!p || typeof p !== 'string') return '';
  const norm = path.normalize(p);
  const root = path.parse(norm).root;
  const stripped = norm === root ? norm : norm.replace(/[\\/]+$/, '');
  return stripped.toLowerCase();
}

function isExternalToWorkspace(filePath, workspaceRoot) {
  if (!filePath || typeof filePath !== 'string' || !workspaceRoot) return false;
  const raw = filePath.trim();
  if (!raw) return false;
  const isAbsLike = path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw);
  if (!isAbsLike) return false;
  const rel = path.relative(path.resolve(workspaceRoot), path.resolve(raw));
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
}

function matchSingleFile({
  rawFileArg,
  allConcepts,
  workspaceRoot,
  bundleRoot,
  collectPrimaryResourceUris,
  collectSecondarySourceUris,
  missingQueriedFiles
}) {
  const fileMatches = [];
  const wsTarget = path.resolve(workspaceRoot, rawFileArg);
  const cwdTarget = path.resolve(process.cwd(), rawFileArg);
  const strippedBundleRel = rawFileArg.replace(/^[\/\\]+/, '').replace(/^(?:docs[\/\\])?okf[\/\\]/i, '');
  const bundleTarget = path.resolve(bundleRoot, strippedBundleRel);
  const targetFile = fs.existsSync(wsTarget)
    ? wsTarget
    : (fs.existsSync(cwdTarget) ? cwdTarget : (fs.existsSync(bundleTarget) ? bundleTarget : wsTarget));
  const targetExists = fs.existsSync(targetFile);
  const normalizedTarget = normalizeComparablePath(targetFile);

  // Tier 1A (primary resource / direct concept file) & Tier 1B (secondary sources): Exact file match or enclosing directory resource
  const tier1Primary = [];
  const tier1Secondary = [];
  for (const c of allConcepts) {
    if (normalizeComparablePath(c.absolutePath) === normalizedTarget) {
      tier1Primary.push({ concept: c, matchTier: 'primary' });
      continue;
    }
    let matchedPrimary = false;
    for (const uri of collectPrimaryResourceUris(c.frontmatter)) {
      const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
      if (resPath) {
        const normalizedRes = normalizeComparablePath(resPath);
        if (normalizedTarget === normalizedRes || normalizedTarget.startsWith(normalizedRes + path.sep)) {
          tier1Primary.push({ concept: c, matchTier: 'primary' });
          matchedPrimary = true;
          break;
        }
      }
    }
    if (matchedPrimary) continue;

    for (const uri of collectSecondarySourceUris(c.frontmatter)) {
      const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
      if (resPath) {
        const normalizedRes = normalizeComparablePath(resPath);
        if (normalizedTarget === normalizedRes || normalizedTarget.startsWith(normalizedRes + path.sep)) {
          tier1Secondary.push({ concept: c, matchTier: 'secondary' });
          break;
        }
      }
    }
  }
  fileMatches.push(...tier1Primary, ...tier1Secondary);

  // Tier 1C: Suffix / Basename fallback when the queried path does not exist at that exact relative location
  if (fileMatches.length === 0 && !targetExists) {
    const rawRelNorm = rawFileArg.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
    const targetBase = path.basename(normalizedTarget);
    const suffixPrimary = [];
    const suffixSecondary = [];
    const basePrimary = [];
    const baseSecondary = [];

    for (const c of allConcepts) {
      let hitPrimarySuffix = false;
      let hitPrimaryBase = false;
      if (rawRelNorm.endsWith('.md')) {
        const cRel = String(c.relativePath || '').replace(/\\/g, '/').toLowerCase();
        const cBase = path.basename(cRel);
        if (rawRelNorm.includes('/') && (cRel === rawRelNorm || cRel.endsWith('/' + rawRelNorm))) {
          suffixPrimary.push({ concept: c, matchTier: 'primary', fallback: 'fallback-suffix' });
          continue;
        }
        if (targetBase && cBase === targetBase) {
          basePrimary.push({ concept: c, matchTier: 'primary', fallback: 'fallback-basename' });
          hitPrimaryBase = true;
        }
      }
      for (const uri of collectPrimaryResourceUris(c.frontmatter)) {
        const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
        if (!resPath) continue;
        const resRel = path.relative(workspaceRoot, resPath).replace(/\\/g, '/').toLowerCase();
        const resBase = path.basename(resPath).toLowerCase();
        if (rawRelNorm.includes('/') && (resRel === rawRelNorm || resRel.endsWith('/' + rawRelNorm))) {
          suffixPrimary.push({ concept: c, matchTier: 'primary', fallback: 'fallback-suffix' });
          hitPrimarySuffix = true;
          break;
        }
        if (targetBase && resBase === targetBase) {
          basePrimary.push({ concept: c, matchTier: 'primary', fallback: 'fallback-basename' });
          hitPrimaryBase = true;
        }
      }
      if (hitPrimarySuffix) continue;

      for (const uri of collectSecondarySourceUris(c.frontmatter)) {
        const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
        if (!resPath) continue;
        const resRel = path.relative(workspaceRoot, resPath).replace(/\\/g, '/').toLowerCase();
        const resBase = path.basename(resPath).toLowerCase();
        if (rawRelNorm.includes('/') && (resRel === rawRelNorm || resRel.endsWith('/' + rawRelNorm))) {
          suffixSecondary.push({ concept: c, matchTier: 'secondary', fallback: 'fallback-suffix' });
          break;
        }
        if (!hitPrimaryBase && targetBase && resBase === targetBase) {
          baseSecondary.push({ concept: c, matchTier: 'secondary', fallback: 'fallback-basename' });
          break;
        }
      }
    }

    if (suffixPrimary.length > 0 || suffixSecondary.length > 0) {
      fileMatches.push(...suffixPrimary, ...suffixSecondary);
    } else if (basePrimary.length > 0 || baseSecondary.length > 0) {
      fileMatches.push(...basePrimary, ...baseSecondary);
    }
  }

  // Tier 2: Directory / Subsystem match (target resides in the same directory as a documented resource)
  if (fileMatches.length === 0) {
    const wsNorm = normalizeComparablePath(workspaceRoot);
    const tier2Primary = [];
    const tier2Secondary = [];
    for (const c of allConcepts) {
      let matchedDirPrimary = false;
      for (const uri of collectPrimaryResourceUris(c.frontmatter)) {
        const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
        if (resPath) {
          const resDir = normalizeComparablePath(path.dirname(path.normalize(resPath)));
          if (resDir !== wsNorm && (normalizedTarget === resDir || normalizedTarget.startsWith(resDir + path.sep))) {
            tier2Primary.push({ concept: c, matchTier: 'directory' });
            matchedDirPrimary = true;
            break;
          }
        }
      }
      if (matchedDirPrimary) continue;

      for (const uri of collectSecondarySourceUris(c.frontmatter)) {
        const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
        if (resPath) {
          const resDir = normalizeComparablePath(path.dirname(path.normalize(resPath)));
          if (resDir !== wsNorm && (normalizedTarget === resDir || normalizedTarget.startsWith(resDir + path.sep))) {
            tier2Secondary.push({ concept: c, matchTier: 'directory' });
            break;
          }
        }
      }
    }
    fileMatches.push(...tier2Primary, ...tier2Secondary);
  }

  // Tier 2B: Root repository hygiene/config file fallback (e.g. .gitignore, .gitattributes, LICENSE)
  if (fileMatches.length === 0 && !isExternalToWorkspace(rawFileArg, workspaceRoot) && isRootHygieneFile(rawFileArg, workspaceRoot)) {
    const baseName = path.basename(normalizedTarget).toLowerCase();
    if (GIT_HYGIENE_FILES.has(baseName)) {
      for (const c of allConcepts) {
        const fm = c.frontmatter || {};
        const rel = (c.relativePath || '').toLowerCase();
        const title = (fm.title || '').toLowerCase();
        const tags = (fm.tags || []).map(t => String(t).toLowerCase());
        if (rel.includes('git') || title.includes('git') || tags.includes('git')) {
          fileMatches.push({ concept: c, matchTier: 'root-config' });
        }
      }
    }
    if (fileMatches.length === 0) {
      const rootReadme = normalizeComparablePath(path.join(workspaceRoot, 'README.md'));
      const rootPkg = normalizeComparablePath(path.join(workspaceRoot, 'package.json'));
      for (const c of allConcepts) {
        for (const uri of collectPrimaryResourceUris(c.frontmatter)) {
          const resPath = resolveResourceLocalPath(uri, workspaceRoot, bundleRoot);
          if (resPath) {
            const normRes = normalizeComparablePath(resPath);
            if (normRes === rootReadme || normRes === rootPkg) {
              fileMatches.push({ concept: c, matchTier: 'root-config' });
              break;
            }
          }
        }
        if (fileMatches.length > 0) break;
      }
    }
  }

  if (!targetExists && fileMatches.length > 0 && !missingQueriedFiles.includes(rawFileArg)) {
    missingQueriedFiles.push(rawFileArg);
  }

  return fileMatches;
}

function matchFileTargets({
  rawFileArgs,
  allConcepts,
  workspaceRoot,
  bundleRoot,
  collectPrimaryResourceUris,
  collectSecondarySourceUris
}) {
  const missingQueriedFiles = [];
  const byRelPath = new Map();
  const tierPriority = { primary: 3, secondary: 2, directory: 1, 'root-config': 1 };

  for (const rawFileArg of rawFileArgs) {
    const matches = matchSingleFile({
      rawFileArg,
      allConcepts,
      workspaceRoot,
      bundleRoot,
      collectPrimaryResourceUris,
      collectSecondarySourceUris,
      missingQueriedFiles
    });
    for (const entry of matches) {
      const key = entry.concept.relativePath;
      if (!byRelPath.has(key)) {
        byRelPath.set(key, { ...entry });
      } else {
        const existing = byRelPath.get(key);
        if ((tierPriority[entry.matchTier] || 0) > (tierPriority[existing.matchTier] || 0)) {
          existing.matchTier = entry.matchTier;
        }
        if (!existing.fallback && entry.fallback) {
          existing.fallback = entry.fallback;
        }
      }
    }
  }

  const deduped = Array.from(byRelPath.values());
  const primaries = deduped.filter(e => e.matchTier === 'primary');
  const others = deduped.filter(e => e.matchTier !== 'primary');
  return {
    matchedEntries: [...primaries, ...others],
    missingQueriedFiles
  };
}

module.exports = {
  matchFileTargets
};
