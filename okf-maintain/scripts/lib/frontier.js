const fs = require('fs');
const path = require('path');

// === BEGIN OKF SHARED FRONTIER FILTER CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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
// === END OKF SHARED FRONTIER FILTER CORE ===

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

function appendLogEntry(logPath, entries, dateStr) {
  if (!fs.existsSync(logPath)) return false;
  const rawContent = fs.readFileSync(logPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');
  const dateHeading = `## ${dateStr}`;

  const newEntriesText = entries.map(e => `- ${e}`).join('\n');
  const headingDates = [];
  const headingRe = /^## (\d{4}-\d{2}-\d{2})\b/gm;
  let hm;
  while ((hm = headingRe.exec(content)) !== null) {
    headingDates.push(hm[1]);
  }
  const isChronological =
    /newest\s+(?:entries|changes)\s+at\s+the\s+bottom/i.test(content) ||
    (headingDates.length >= 2 && headingDates[0] < headingDates[headingDates.length - 1]);
  const hasBlankLineAfterHeading = /^## \d{4}-\d{2}-\d{2}[ \t]*\n\n/m.test(content);
  const headingSep = hasBlankLineAfterHeading ? '\n\n' : '\n';
  let newContent;

  const escapedHeading = dateHeading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactHeadingRe = new RegExp(`^${escapedHeading}[ \\t]*$`, 'm');
  const existingMatch = exactHeadingRe.exec(content);

  if (existingMatch) {
    const headingStart = existingMatch.index;
    const afterHeadingIdx = headingStart + existingMatch[0].length;
    const restAfterHeading = content.slice(afterHeadingIdx);
    const nextSectionMatch = restAfterHeading.match(/\n## \d{4}-\d{2}-\d{2}\b/);
    const sectionBody = nextSectionMatch ? restAfterHeading.slice(0, nextSectionMatch.index) : restAfterHeading;
    const afterSection = nextSectionMatch ? restAfterHeading.slice(nextSectionMatch.index) : '';

    if (isChronological && sectionBody.trim().length > 0) {
      const trimmedSection = sectionBody.replace(/\n+$/, '');
      const trailingGap = afterSection ? '\n' : '\n';
      newContent =
        content.slice(0, afterHeadingIdx) +
        trimmedSection +
        '\n' +
        newEntriesText +
        trailingGap +
        afterSection;
    } else {
      const localSep = /^\n\n/.test(sectionBody) || (sectionBody.trim().length === 0 && hasBlankLineAfterHeading) ? '\n\n' : '\n';
      const cleanedBody = sectionBody.replace(/^\n+/, '');
      newContent =
        content.slice(0, headingStart) +
        dateHeading +
        localSep +
        newEntriesText +
        (cleanedBody ? '\n' + cleanedBody : '\n') +
        afterSection;
    }
  } else if (isChronological) {
    newContent = content.trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n`;
  } else {
    const firstHeadingMatch = content.match(/\n(## \d{4}-\d{2}-\d{2}|[-\*]\s+(?:\*\*|\[)?\d{4}-\d{2}-\d{2})/);
    if (firstHeadingMatch) {
      const idx = firstHeadingMatch.index;
      const isBullet = firstHeadingMatch[1].startsWith('-') || firstHeadingMatch[1].startsWith('*');
      if (isBullet) {
        newContent = content.slice(0, idx).trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n\n` + content.slice(idx + 1);
      } else {
        newContent = content.slice(0, idx) + `\n\n${dateHeading}${headingSep}${newEntriesText}\n` + content.slice(idx);
      }
    } else {
      newContent = content.trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n`;
    }
  }

  fs.writeFileSync(logPath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return true;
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
