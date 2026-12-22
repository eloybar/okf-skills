const fs = require('fs');
const path = require('path');
const { appendLogEntry } = require('./log-rotation.js');

const {
  IGNORED_FRONTIER_EXTENSIONS,
  IGNORED_FRONTIER_FILES,
  IGNORED_FRONTIER_DIRS,
  isBoilerplateFrontierFile,
  isHashedBuildAsset,
  compileGitignorePattern,
  loadGitignorePatterns,
  isOkfBundleDir,
  isCoveredByResource
} = require('./okf-core.js');

function createFrontier({ parseFrontmatter, resolveResourceLocalPath }) {

function healStaleHashedAssetBindings(conceptFiles, workspaceRoot, bundleRoot) {
  const healed = [];
  for (const cFile of conceptFiles) {
    let content;
    try { content = fs.readFileSync(cFile, 'utf8'); } catch (e) { continue; }
    const fm = parseFrontmatter(content);
    if (!fm || !Array.isArray(fm.sources)) continue;
    let modified = false;
    let updatedContent = content;
    for (const src of fm.sources) {
      const rawResource = typeof src === 'string' ? src : (src && src.resource);
      if (!rawResource || /^https?:\/\//i.test(rawResource)) continue;
      if (!isHashedBuildAsset(rawResource)) continue;
      const local = resolveResourceLocalPath(rawResource, workspaceRoot, bundleRoot);
      if (!local || fs.existsSync(local)) continue;
      const assetDir = path.dirname(local);
      if (!fs.existsSync(assetDir)) continue;
      const base = path.basename(local);
      const m = base.match(/^([a-zA-Z0-9_.-]+?)-([a-zA-Z0-9_-]{8,})(\.(?:js|mjs|cjs|css))$/i);
      if (!m) continue;
      const [, stem, , ext] = m;
      const candidates = fs.readdirSync(assetDir).filter(f => {
        if (!f.startsWith(stem + '-') || !f.endsWith(ext)) return false;
        return isHashedBuildAsset('assets/' + f);
      });
      if (candidates.length === 1) {
        const newRawResource = rawResource.slice(0, rawResource.length - base.length) + candidates[0];
        if (updatedContent.includes(rawResource)) {
          updatedContent = updatedContent.split(rawResource).join(newRawResource);
          modified = true;
        }
      }
    }
    if (modified) {
      fs.writeFileSync(cFile, updatedContent, 'utf8');
      healed.push({
        file: path.relative(bundleRoot, cFile).replace(/\\/g, '/'),
        fullPath: cFile,
        resource: 'hashed-asset'
      });
    }
  }
  return healed;
}

function scanWorkspaceFiles(dir, workspaceRoot, documentedResources, results = [], gitignorePatterns = null, bundleRoot = null) {
  if (!fs.existsSync(dir)) return results;
  if (gitignorePatterns === null) {
    gitignorePatterns = loadGitignorePatterns(workspaceRoot);
  }
  const files = fs.readdirSync(dir);
  const normBundleRoot = bundleRoot ? path.resolve(bundleRoot).toLowerCase() : null;
  
  for (const file of files) {
    if (IGNORED_FRONTIER_DIRS.has(file)) continue;
    const fullPath = path.join(dir, file);
    const relPath = path.relative(workspaceRoot, fullPath).replace(/\\/g, '/');
    
    let ignoredByGitignore = false;
    for (const regex of gitignorePatterns) {
      if (regex.test(relPath)) {
        ignoredByGitignore = true;
        break;
      }
    }
    if (ignoredByGitignore) continue;

    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (e) {
      continue;
    }

    if (stat.isDirectory()) {
      if (fs.existsSync(path.join(fullPath, '.git'))) continue;
      // An OKF bundle's own files (concepts, index.md, log.md, viz.html) are the
      // documentation, not undocumented workspace files. Skip the active bundle,
      // any nested bundle directory, and any child sub-package that hosts its own
      // nested OKF bundle (okf/ or docs/okf/).
      if (normBundleRoot && path.resolve(fullPath).toLowerCase() === normBundleRoot) continue;
      if (isOkfBundleDir(fullPath)) continue;
      const childOkf = path.join(fullPath, 'okf');
      const childDocsOkf = path.join(fullPath, 'docs', 'okf');
      if (
        (isOkfBundleDir(childOkf) && path.resolve(childOkf).toLowerCase() !== normBundleRoot) ||
        (isOkfBundleDir(childDocsOkf) && path.resolve(childDocsOkf).toLowerCase() !== normBundleRoot)
      ) {
        continue;
      }
      scanWorkspaceFiles(fullPath, workspaceRoot, documentedResources, results, gitignorePatterns, bundleRoot);
    } else if (stat.isFile()) {
      const ext = path.extname(file).toLowerCase();
      if (IGNORED_FRONTIER_EXTENSIONS.has(ext)) continue;
      if (isHashedBuildAsset(relPath)) continue;
      if (isBoilerplateFrontierFile(relPath)) continue;
      if (!IGNORED_FRONTIER_FILES.has(file.toLowerCase())) {
        if (!isCoveredByResource(relPath, fullPath, documentedResources)) {
          results.push({ path: relPath, absolutePath: fullPath });
        }
      }
    }
  }
  return results;
}

function walkConceptFiles(dir, list = []) {
  if (!fs.existsSync(dir)) return list;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      walkConceptFiles(fullPath, list);
    } else if (stat.isFile() && file.endsWith('.md')) {
      if (file !== 'index.md' && file !== 'log.md') {
        list.push(fullPath);
      }
    }
  }
  return list;
}

function collectBundleMarkdownLower(bundleRoot) {
  if (!bundleRoot || !fs.existsSync(bundleRoot)) return '';
  const chunks = [];
  for (const name of ['index.md', 'log.md']) {
    const p = path.join(bundleRoot, name);
    if (fs.existsSync(p)) chunks.push(fs.readFileSync(p, 'utf8').toLowerCase());
  }
  for (const cFile of walkConceptFiles(bundleRoot)) {
    try {
      chunks.push(fs.readFileSync(cFile, 'utf8').toLowerCase());
    } catch (e) {}
  }
  return chunks.join('\n');
}

function isAcknowledgedInBundle(relPath, bundleMarkdownLower) {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(norm);
  if (bundleMarkdownLower.includes(norm) || bundleMarkdownLower.includes('`' + base + '`')) {
    return true;
  }
  const parts = norm.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dirPrefix = parts.slice(0, i).join('/');
    const dirName = parts[i - 1];
    if (
      bundleMarkdownLower.includes('`' + dirPrefix + '/`') ||
      bundleMarkdownLower.includes('`' + dirName + '/`')
    ) {
      return true;
    }
  }
  const ellipsisRe = /`(?:\u2026|\.{3})([^`\r\n]{8,})`/g;
  let m;
  while ((m = ellipsisRe.exec(bundleMarkdownLower)) !== null) {
    if (base.endsWith(m[1])) return true;
  }
  return false;
}

function updateIndexFrontier(indexPath, frontierList, documentedResources, workspaceRoot = null) {
  if (!fs.existsSync(indexPath)) {
    return { updated: false, added: 0, removed: 0, alreadyListed: 0 };
  }
  let content = fs.readFileSync(indexPath, 'utf8');

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const itemRe = /^-\s+`([^`]+)`(?:\s*[—–-]\s*(.*))?$/;

  // Locate the section, bounded by its heading and the next `## ` heading (or EOF).
  // Only the bullet items inside it are managed. Hand-written prose in the section
  // and every section after it are preserved byte-for-byte.
  const headingMatch = content.match(/^## Not yet specified[^\r\n]*$/m);
  let before, section, after;
  if (headingMatch) {
    const start = headingMatch.index;
    const bodyStart = start + headingMatch[0].length;
    const nextIdx = content.slice(bodyStart).search(/^## /m);
    const end = nextIdx === -1 ? content.length : bodyStart + nextIdx;
    before = content.slice(0, start);
    section = content.slice(start, end);
    after = content.slice(end);
  } else {
    if (frontierList.length === 0) {
      return { updated: false, added: 0, removed: 0, alreadyListed: 0 };
    }
    before = content.trimEnd() + eol + eol;
    section = '## Not yet specified' + eol;
    after = '';
  }

  const lines = section.split(/\r?\n/);
  let modified = !headingMatch;
  let removedCount = 0;
  const bundleRel = workspaceRoot
    ? path.relative(workspaceRoot, path.dirname(indexPath)).replace(/\\/g, '/').toLowerCase()
    : '';
  const frontierSet = new Set(frontierList.map(f => f.path.replace(/\\/g, '/').toLowerCase()));

  // 1. Drop managed bullet items whose file is now documented, deleted, or excluded.
  //    Hand-written notes (custom prose after `—` or multi-line indented continuations)
  //    are never deleted by maintain.
  const kept = [];
  const listed = new Set();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(itemRe);
    if (m) {
      const key = m[1].replace(/\\/g, '/').toLowerCase();
      const hasContinuation = (i + 1 < lines.length) && /^\s+\S/.test(lines[i + 1]);
      const isAutoGeneratedBullet = !hasContinuation && (!m[2] || m[2].trim() === 'Undocumented codebase file.');
      if (isAutoGeneratedBullet) {
        // Also self-heal auto-generated entries that point inside this bundle;
        // earlier versions listed the bundle's own files as frontier.
        const inBundle = bundleRel !== '' && key.startsWith(bundleRel + '/');
        const existsOnDisk = !workspaceRoot || fs.existsSync(path.join(workspaceRoot, m[1]));
        if (
          inBundle ||
          isCoveredByResource(key, key, documentedResources) ||
          !existsOnDisk ||
          !frontierSet.has(key)
        ) {
          modified = true;
          removedCount++;
          continue;
        }
      }
      listed.add(key);
    }
    kept.push(line);
  }

  // 2. Add frontier files not already acknowledged anywhere in the bundle. A path
  //    or backtick-quoted filename the author already explains in prose counts as
  //    listed, which matches how `--check` decides what is unindexed.
  const bundleMarkdownLower = content.toLowerCase() + '\n' + collectBundleMarkdownLower(path.dirname(indexPath));
  const additions = frontierList
    .filter(f => {
      const norm = f.path.toLowerCase();
      return !listed.has(norm) && !isCoveredByResource(norm, f.absolutePath || norm, documentedResources) && !isAcknowledgedInBundle(norm, bundleMarkdownLower);
    })
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(f => `- \`${f.path}\` — Undocumented codebase file.`);

  const alreadyListedCount = Math.max(0, frontierList.length - additions.length);
  if (!headingMatch && additions.length === 0) {
    return { updated: false, added: 0, removed: 0, alreadyListed: alreadyListedCount };
  }

  if (additions.length > 0) {
    modified = true;
    // Insert after the last existing bullet (and any indented continuation lines),
    // or directly under the heading.
    let insertAt = 1;
    for (let i = 0; i < kept.length; i++) {
      if (itemRe.test(kept[i])) {
        insertAt = i + 1;
        while (insertAt < kept.length && /^\s+\S/.test(kept[insertAt])) {
          insertAt++;
        }
      }
    }
    kept.splice(insertAt, 0, ...additions);
  }

  if (!modified) {
    return { updated: false, added: 0, removed: 0, alreadyListed: alreadyListedCount };
  }

  let newSection = kept.join(eol);
  if (after && !/(\r?\n){2}$/.test(newSection)) newSection = newSection.trimEnd() + eol + eol;
  if (!after) newSection = newSection.trimEnd() + eol;
  fs.writeFileSync(indexPath, before + newSection + after, 'utf8');
  return {
    updated: true,
    added: additions.length,
    removed: removedCount,
    alreadyListed: alreadyListedCount
  };
}

function extractIndexedConceptPaths(indexContent) {
  const indexedSet = new Set();
  const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
  let m;
  while ((m = linkRe.exec(indexContent)) !== null) {
    let raw = m[1].replace(/[?#].*$/, '').trim();
    if (!raw || /^(?:https?:|mailto:|file:|git:)/i.test(raw)) continue;
    try {
      raw = decodeURIComponent(raw);
    } catch (e) {}
    const norm = raw.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').toLowerCase();
    if (norm) indexedSet.add(norm);
  }
  return indexedSet;
}

function findUnindexedConcepts(indexPath, allConceptRecords) {
  if (!fs.existsSync(indexPath) || !Array.isArray(allConceptRecords)) return [];
  const indexContent = fs.readFileSync(indexPath, 'utf8');
  const indexedSet = extractIndexedConceptPaths(indexContent);
  return allConceptRecords.filter(rec => {
    if (String(rec.status || '').toLowerCase() === 'deprecated') return false;
    return !indexedSet.has(rec.file.toLowerCase());
  });
}

function updateIndexConcepts(indexPath, unindexedRecords) {
  if (!fs.existsSync(indexPath) || !Array.isArray(unindexedRecords) || unindexedRecords.length === 0) {
    return false;
  }
  const rawContent = fs.readFileSync(indexPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');

  const newBullets = unindexedRecords
    .slice()
    .sort((a, b) => a.file.localeCompare(b.file))
    .map(rec => `- [${rec.title}](/${rec.file})`)
    .join('\n');

  let newContent;
  const conceptHeadingMatch = content.match(/^##\s+(?!Archived\s+Concepts\b).*concepts.*$/im);
  if (conceptHeadingMatch) {
    const headingEnd = conceptHeadingMatch.index + conceptHeadingMatch[0].length;
    const rest = content.slice(headingEnd);
    const nextHeadingMatch = rest.match(/\n##\s+/);
    const sectionEnd = nextHeadingMatch ? headingEnd + nextHeadingMatch.index : content.length;
    const beforeSectionEnd = content.slice(0, sectionEnd).trimEnd();
    const afterSectionEnd = content.slice(sectionEnd);
    newContent =
      beforeSectionEnd +
      '\n' +
      newBullets +
      '\n' +
      (afterSectionEnd ? '\n' + afterSectionEnd.replace(/^\n+/, '') : '');
  } else {
    const specialHeadingMatch = content.match(/^##\s+(?:Not yet specified|Archived Concepts|Provenance)\b/im);
    if (specialHeadingMatch) {
      const insertIdx = specialHeadingMatch.index;
      const before = content.slice(0, insertIdx).trimEnd();
      const after = content.slice(insertIdx);
      newContent = before + '\n\n## Concepts\n' + newBullets + '\n\n' + after;
    } else {
      newContent = content.trimEnd() + '\n\n## Concepts\n' + newBullets + '\n';
    }
  }

  fs.writeFileSync(indexPath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return true;
}
  return {
    IGNORED_FRONTIER_EXTENSIONS,
    isBoilerplateFrontierFile,
    isHashedBuildAsset,
    healStaleHashedAssetBindings,
    IGNORED_FRONTIER_FILES,
    compileGitignorePattern,
    loadGitignorePatterns,
    isOkfBundleDir,
    isCoveredByResource,
    scanWorkspaceFiles,
    walkConceptFiles,
    collectBundleMarkdownLower,
    isAcknowledgedInBundle,
    updateIndexFrontier,
    appendLogEntry,
    extractIndexedConceptPaths,
    findUnindexedConcepts,
    updateIndexConcepts
  };
}

module.exports = { createFrontier };
