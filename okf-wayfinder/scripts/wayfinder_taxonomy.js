const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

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

function addDocumentedResource(rawUri, workspaceRoot, resourceSet, conceptResources) {
  const resolved = resolveResourceLocalPath(rawUri, workspaceRoot);
  if (!resolved) return;
  const relNorm = path.relative(workspaceRoot, resolved).replace(/\\/g, '/');
  resourceSet.add(relNorm.toLowerCase());
  resourceSet.add(path.resolve(resolved).toLowerCase());
  resourceSet.add(path.normalize(resolved));
  if (conceptResources) {
    conceptResources.push(relNorm);
  }
}

/**
 * Recursively scans files in directory to collect OKF metadata, existing concepts, and subdirectories.
 */
function scanBundleTaxonomy(
  dir,
  bundleRoot,
  workspaceRoot,
  taxonomy = {
    types: new Set(),
    tags: new Set(),
    resources: new Set(),
    concepts: [],
    subdirectories: new Set()
  }
) {
  if (!fs.existsSync(dir)) return taxonomy;
  if (!taxonomy.concepts) taxonomy.concepts = [];
  if (!taxonomy.subdirectories) taxonomy.subdirectories = new Set();

  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (e) {
      continue;
    }

    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      scanBundleTaxonomy(fullPath, bundleRoot, workspaceRoot, taxonomy);
    } else if (stat.isFile() && file.endsWith('.md')) {
      const lower = file.toLowerCase();
      if (lower === 'index.md' || lower === 'log.md') continue;

      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        const fm = parseFrontmatter(content);
        if (fm) {
          if (fm.type) {
            taxonomy.types.add(fm.type);
          }
          if (Array.isArray(fm.tags)) {
            fm.tags.forEach(t => taxonomy.tags.add(t));
          }

          const conceptResources = [];
          if (fm.resource) {
            addDocumentedResource(fm.resource, workspaceRoot, taxonomy.resources, conceptResources);
          }
          if (Array.isArray(fm.sources)) {
            fm.sources.forEach(src => {
              const rawResource = typeof src === 'string' ? src : (src && src.resource);
              if (rawResource && !/^https?:\/\//i.test(rawResource)) {
                addDocumentedResource(rawResource, workspaceRoot, taxonomy.resources, conceptResources);
              }
            });
          }
          if (fm.computation) {
            addDocumentedResource(fm.computation, workspaceRoot, taxonomy.resources, conceptResources);
          }
          if (fm.executor && fm.executor.resource) {
            addDocumentedResource(fm.executor.resource, workspaceRoot, taxonomy.resources, conceptResources);
          }
          if (fm.attester && fm.attester.resource) {
            addDocumentedResource(fm.attester.resource, workspaceRoot, taxonomy.resources, conceptResources);
          }

          const relToBundle = '/' + path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
          const relDir = path.dirname(relToBundle).replace(/\\/g, '/');
          if (relDir && relDir !== '/' && relDir !== '.') {
            taxonomy.subdirectories.add(relDir);
          }

          const title = fm.title || path.basename(file, '.md');
          taxonomy.concepts.push({
            title,
            type: fm.type || 'Concept',
            status: fm.status || 'stable',
            bundlePath: relToBundle,
            markdownLink: `[${title}](${relToBundle})`,
            resources: conceptResources
          });
        }
      } catch (err) {
        // Fail silently for individual read errors
      }
    }
  }
  return taxonomy;
}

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

/**
 * Recursively scans the workspace to find files that do not have associated concepts.
 */
function scanWorkspace(dir, workspaceRoot, documentedResources, results = [], gitignorePatterns = null, bundleRoot = null) {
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
      // Skip nested git repositories / submodules / worktrees
      if (fs.existsSync(path.join(fullPath, '.git'))) continue;
      // Skip active or nested OKF bundles and child sub-packages that host their own OKF bundle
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
      scanWorkspace(fullPath, workspaceRoot, documentedResources, results, gitignorePatterns, bundleRoot);
    } else if (stat.isFile()) {
      const ext = path.extname(file).toLowerCase();
      if (IGNORED_FRONTIER_EXTENSIONS.has(ext)) continue;
      if (isHashedBuildAsset(relPath)) continue;
      if (isBoilerplateFrontierFile(relPath)) continue;
      const normalized = path.normalize(fullPath);
      if (!isCoveredByResource(relPath, fullPath, documentedResources)) {
        // Skip common auxiliary and agent-steering files that do not warrant dedicated concept maps
        if (!IGNORED_FRONTIER_FILES.has(file.toLowerCase())) {
          results.push({
            path: relPath,
            absolutePath: normalized
          });
        }
      }
    }
  }
  return results;
}

/**
 * Clusters flat frontier files into logical module/directory candidates with a primary resource and companion sources.
 */
function clusterFrontier(frontierList) {
  const groups = new Map();

  for (const item of frontierList) {
    const parts = item.path.split('/');
    const groupKey = parts.length > 1 ? parts[0] : '.';
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
    }
    groups.get(groupKey).push(item.path);
  }

  const clustered = [];
  for (const [directory, files] of groups.entries()) {
    const sorted = [...files].sort((a, b) => {
      const score = (p) => {
        const base = path.basename(p).toLowerCase();
        if (base === 'skill.md') return 0;
        if (base.startsWith('index.') || base.startsWith('main.')) return 1;
        if (base === 'readme.md') return 2;
        if (p.endsWith('.sql')) return 3;
        if (p.endsWith('.js') || p.endsWith('.ts') || p.endsWith('.py')) return 4;
        return 5;
      };
      return score(a) - score(b) || a.localeCompare(b);
    });

    const primaryCandidate = sorted[0];
    const companionFiles = sorted.slice(1);
    let suggestedType = 'Concept';
    if (sorted.some(f => path.basename(f) === 'SKILL.md')) {
      suggestedType = 'Skill';
    } else if (sorted.some(f => f.endsWith('.sql'))) {
      suggestedType = 'Attested Computation';
    } else if (directory === '.github' || directory === 'scripts' || sorted.some(f => f.endsWith('.sh') || f.endsWith('.ps1') || f.endsWith('.yml'))) {
      suggestedType = 'Utility';
    }

    clustered.push({
      directory,
      suggestedType,
      primaryCandidate,
      companionFiles,
      fileCount: sorted.length
    });
  }

  return clustered.sort((a, b) => b.fileCount - a.fileCount || a.directory.localeCompare(b.directory));
}

/**
 * Extracts code telemetry, exports, local imports, git history, and matching OKF concept cross-links for a target file.
 */
function inspectFileTelemetry(targetFile, workspaceRoot, taxonomy) {
  const resolvedPath = path.resolve(workspaceRoot, targetFile);
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    return {
      success: false,
      error: `Target file not found: ${targetFile}`
    };
  }

  const relPath = path.relative(workspaceRoot, resolvedPath).replace(/\\/g, '/');
  const fileUri = `file:///${resolvedPath.replace(/\\/g, '/')}`;
  const content = fs.readFileSync(resolvedPath, 'utf8');

  // 1. Extract exported symbols / functions / tables
  const exportedSymbols = new Set();
  const cjsMatch = content.match(/module\.exports\s*=\s*\{([^}]+)\}/);
  if (cjsMatch) {
    cjsMatch[1].split(',').forEach(part => {
      const sym = part.split(':')[0].trim();
      if (sym && /^[a-zA-Z0-9_$]+$/.test(sym)) exportedSymbols.add(sym);
    });
  }
  const namedExports = content.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([a-zA-Z0-9_$]+)/g);
  for (const m of namedExports) {
    exportedSymbols.add(m[1]);
  }
  const fnDecls = content.matchAll(/function\s+([a-zA-Z0-9_$]+)\s*\(/g);
  for (const m of fnDecls) {
    if (exportedSymbols.size < 15) exportedSymbols.add(m[1]);
  }
  const sqlTables = content.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_.`"-]+)/gi);
  for (const m of sqlTables) {
    exportedSymbols.add(m[1]);
  }

  // 2. Extract local relative imports / requires
  const localImports = new Set();
  const requireMatches = content.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g);
  for (const m of requireMatches) {
    localImports.add(m[1]);
  }
  const importMatches = content.matchAll(/from\s+['"](\.[^'"]+)['"]/g);
  for (const m of importMatches) {
    localImports.add(m[1]);
  }

  const resolvedImportPaths = [];
  const fileDir = path.dirname(resolvedPath);
  for (const imp of localImports) {
    const candidates = [
      path.resolve(fileDir, imp),
      path.resolve(fileDir, imp + '.js'),
      path.resolve(fileDir, imp + '.ts'),
      path.resolve(fileDir, imp, 'index.js')
    ];
    const found = candidates.find(c => fs.existsSync(c));
    const normImp = path.relative(workspaceRoot, found || candidates[0]).replace(/\\/g, '/');
    resolvedImportPaths.push(normImp);
  }

  // 3. Match related concepts by imported files or shared subsystem directory
  const GENERIC_TOP_CONTAINERS = new Set([
    'src', 'lib', 'app', 'packages', 'apps', 'server', 'client', 'backend', 'frontend', 'services', 'modules'
  ]);
  const MAX_RELATED_CONCEPTS = 8;
  const importedMatches = [];
  const moduleMatches = [];
  const seenConcepts = new Set();
  const pathParts = relPath.toLowerCase().split('/').filter(Boolean);
  const isGenericContainer = pathParts.length >= 2 && GENERIC_TOP_CONTAINERS.has(pathParts[0]);
  const enclosingModulePrefix = pathParts.length >= 3 && isGenericContainer
    ? `${pathParts[0]}/${pathParts[1]}`
    : (pathParts.length >= 2 ? pathParts[0] : '');
  const directContainerOnly = pathParts.length === 2 && isGenericContainer;

  for (const concept of (taxonomy.concepts || [])) {
    const cResources = (concept.resources || []).map(r => r.toLowerCase());
    let importedReason = null;
    let moduleReason = null;

    for (const impPath of resolvedImportPaths) {
      if (cResources.includes(impPath.toLowerCase())) {
        importedReason = `Documents imported dependency (${impPath})`;
        break;
      }
    }
    if (!importedReason && enclosingModulePrefix && enclosingModulePrefix !== relPath.toLowerCase()) {
      const sharesModule = directContainerOnly
        ? cResources.some(r => r.startsWith(enclosingModulePrefix + '/') && !r.slice(enclosingModulePrefix.length + 1).includes('/'))
        : cResources.some(r => r.startsWith(enclosingModulePrefix + '/'));
      if (sharesModule) {
        moduleReason = `Shares enclosing module (${enclosingModulePrefix}/)`;
      }
    }

    const reason = importedReason || moduleReason;
    if (reason && !seenConcepts.has(concept.bundlePath)) {
      seenConcepts.add(concept.bundlePath);
      const entry = {
        title: concept.title,
        type: concept.type,
        bundlePath: concept.bundlePath,
        markdownLink: concept.markdownLink,
        reason
      };
      if (importedReason) {
        importedMatches.push(entry);
      } else {
        moduleMatches.push(entry);
      }
    }
  }
  const relatedConcepts = [...importedMatches, ...moduleMatches].slice(0, MAX_RELATED_CONCEPTS);

  // 4. Git telemetry (lastModified & primary contributors)
  let lastModified = null;
  const primaryAuthors = [];
  try {
    const iso = execFileSync('git', ['log', '-1', '--format=%aI', '--', relPath], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (iso) lastModified = iso;
  } catch (e) {}

  if (!lastModified) {
    try {
      lastModified = fs.statSync(resolvedPath).mtime.toISOString();
    } catch (e) {}
  }

  try {
    const shortlog = execFileSync('git', ['shortlog', '-sn', '--no-merges', 'HEAD', '--', relPath], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (shortlog) {
      for (const line of shortlog.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(.+)$/);
        if (m) {
          primaryAuthors.push({ commits: Number(m[1]), author: m[2].trim() });
        }
      }
    }
  } catch (e) {}

  const topAuthor = primaryAuthors.length > 0
    ? `human:${primaryAuthors[0].author.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`
    : null;

  return {
    success: true,
    path: relPath,
    absolutePath: resolvedPath,
    fileUri,
    exportedSymbols: Array.from(exportedSymbols),
    localImports: resolvedImportPaths,
    relatedConcepts,
    git: {
      lastModified,
      primaryAuthors,
      suggestedVerifierActor: topAuthor
    }
  };
}

function printHelp() {
  console.log(`
OKF Wayfinder Taxonomy (v0.2) — Bundle Registry, Frontier Clustering & File Telemetry
Usage: node okf-wayfinder/scripts/wayfinder_taxonomy.js [options]

Modes:
  (default)              Scan bundle types, tags, concepts, layoutMode, and undocumented frontierGroups.
  --inspect <file-path>  Extract exported symbols, local imports, relatedConcepts, and Git history for a file.

Options:
  --bundle <path>        Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --full                 Include full resources arrays and frontier absolutePath entries in JSON output.
  -h, --help             Show this help message and exit.
`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const cwd = process.cwd();

  let bundleArg = null;
  const bundleIdx = args.indexOf('--bundle');
  if (bundleIdx !== -1 && args[bundleIdx + 1]) {
    bundleArg = args[bundleIdx + 1];
  }

  let inspectArg = null;
  const inspectIdx = args.indexOf('--inspect');
  if (inspectIdx !== -1 && args[inspectIdx + 1]) {
    inspectArg = args[inspectIdx + 1];
  }

  let bundlePath = bundleArg
    ? path.resolve(cwd, bundleArg)
    : path.resolve(cwd, 'docs/okf');
  if (!bundleArg && !fs.existsSync(bundlePath)) {
    bundlePath = path.resolve(cwd, 'okf');
  }

  let workspaceRoot = cwd;
  if (bundleArg && fs.existsSync(bundlePath)) {
    const parentDir = path.dirname(bundlePath);
    workspaceRoot = path.basename(parentDir).toLowerCase() === 'docs'
      ? path.dirname(parentDir)
      : parentDir;
  }

  if (!fs.existsSync(bundlePath)) {
    console.error(JSON.stringify({ error: `OKF bundle root not found in ${workspaceRoot}` }));
    process.exit(1);
  }

  const taxonomy = {
    types: new Set(),
    tags: new Set(),
    resources: new Set(),
    concepts: [],
    subdirectories: new Set()
  };
  scanBundleTaxonomy(bundlePath, bundlePath, workspaceRoot, taxonomy);

  if (inspectArg) {
    const telemetry = inspectFileTelemetry(inspectArg, workspaceRoot, taxonomy);
    if (!telemetry.success) {
      console.error(JSON.stringify(telemetry, null, 2));
      process.exit(1);
    }
    console.log(JSON.stringify(telemetry, null, 2));
    return;
  }

  // Scan for undocumented files (the frontier)
  const includeFull = args.includes('--full');
  const frontier = scanWorkspace(workspaceRoot, workspaceRoot, taxonomy.resources, [], null, bundlePath);
  const frontierGroups = clusterFrontier(frontier);
  const subdirectories = Array.from(taxonomy.subdirectories).sort();
  const conceptCount = taxonomy.concepts.length;
  const layoutMode = conceptCount >= 10 || subdirectories.length > 0 ? 'nested' : 'flat';

  const serializedConcepts = includeFull
    ? taxonomy.concepts
    : taxonomy.concepts.map(c => ({
        ...c,
        resources: Array.isArray(c.resources) ? c.resources.slice(0, 3) : []
      }));
  const serializedFrontier = includeFull
    ? frontier
    : frontier.map(f => ({ path: f.path }));

  const payload = {
    success: true,
    bundlePath,
    conceptCount,
    layoutMode,
    subdirectories,
    types: Array.from(taxonomy.types),
    tags: Array.from(taxonomy.tags),
    concepts: serializedConcepts,
    frontier: serializedFrontier,
    frontierGroups
  };

  if (includeFull) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    const lines = [
      '{',
      `  "success": true,`,
      `  "bundlePath": ${JSON.stringify(bundlePath)},`,
      `  "conceptCount": ${conceptCount},`,
      `  "layoutMode": ${JSON.stringify(layoutMode)},`,
      `  "subdirectories": ${JSON.stringify(subdirectories)},`,
      `  "types": ${JSON.stringify(payload.types)},`,
      `  "tags": ${JSON.stringify(payload.tags)},`,
      `  "concepts": [`,
      ...serializedConcepts.map((c, i) => `    ${JSON.stringify(c)}${i < serializedConcepts.length - 1 ? ',' : ''}`),
      `  ],`,
      `  "frontier": [`,
      ...serializedFrontier.map((f, i) => `    ${JSON.stringify(f)}${i < serializedFrontier.length - 1 ? ',' : ''}`),
      `  ],`,
      `  "frontierGroups": [`,
      ...frontierGroups.map((g, i) => `    ${JSON.stringify(g)}${i < frontierGroups.length - 1 ? ',' : ''}`),
      `  ]`,
      '}'
    ];
    console.log(lines.join('\n'));
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  scanBundleTaxonomy,
  scanWorkspace,
  clusterFrontier,
  inspectFileTelemetry,
  parseFrontmatter,
  loadGitignorePatterns,
  isBoilerplateFrontierFile
};
