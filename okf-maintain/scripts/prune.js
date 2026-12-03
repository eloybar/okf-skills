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

function extractLinks(markdown) {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*\]\([^`\r\n]*`/g, '');
  const links = [];
  const linkRegex = /\[([^\]]*)\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRegex.exec(stripped)) !== null) {
    links.push({ label: match[1].replace(/`/g, '').trim(), target: match[2] });
  }
  return links;
}

function scanConcepts(dir, bundleRoot, list = []) {
  if (!fs.existsSync(dir)) return list;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      // Ignore archive directory
      const relToBundle = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
      if (relToBundle === 'archive' || relToBundle.startsWith('archive/')) {
        continue;
      }
      scanConcepts(fullPath, bundleRoot, list);
    } else if (stat.isFile() && file.endsWith('.md')) {
      if (file === 'index.md' || file === 'log.md') continue;
      const relPath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
      const content = fs.readFileSync(fullPath, 'utf8');
      const fm = parseFrontmatter(content) || {};
      const links = extractLinks(content);
      if (Array.isArray(fm.sources)) {
        for (const src of fm.sources) {
          const rawResource = typeof src === 'string' ? src : (src && src.resource);
          if (rawResource && typeof rawResource === 'string' && rawResource.endsWith('.md') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(rawResource)) {
            links.push({ label: (src && src.title) || rawResource, target: rawResource });
          }
        }
      }
      list.push({
        fullPath,
        relPath,
        content,
        fm,
        links
      });
    }
  }
  return list;
}

function buildInboundLinkCounts(concepts, bundleRoot) {
  const counts = new Map();
  concepts.forEach(c => counts.set(c.relPath, 0));

  function recordTarget(targetStr, sourceRelPath) {
    if (!targetStr || targetStr.startsWith('http://') || targetStr.startsWith('https://')) return;
    let targetRel = targetStr;
    if (targetRel.startsWith('/')) {
      targetRel = targetRel.slice(1);
    } else {
      const sourceDir = path.dirname(sourceRelPath);
      targetRel = path.normalize(path.join(sourceDir, targetRel)).replace(/\\/g, '/');
    }
    targetRel = targetRel.replace(/#.*$/, '');
    if (counts.has(targetRel)) {
      counts.set(targetRel, counts.get(targetRel) + 1);
    }
  }

  // Scan index.md for references
  const indexPath = path.join(bundleRoot, 'index.md');
  if (fs.existsSync(indexPath)) {
    const indexContent = fs.readFileSync(indexPath, 'utf8');
    const indexLinks = extractLinks(indexContent);
    for (const l of indexLinks) {
      recordTarget(l.target, 'index.md');
    }
  }

  // Scan all concepts for references
  for (const c of concepts) {
    for (const l of c.links) {
      recordTarget(l.target, c.relPath);
    }
  }

  return counts;
}

function updateFrontmatterStatus(content, newStatus, archivedAtISO) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return content;
  let fmText = match[1].replace(/\r\n/g, '\n');

  if (/status:\s*[^\r\n]+/.test(fmText)) {
    fmText = fmText.replace(/status:\s*[^\r\n]+/, `status: ${newStatus}`);
  } else {
    fmText = `status: ${newStatus}\n` + fmText;
  }

  if (archivedAtISO) {
    if (/archived_at:\s*[^\r\n]+/.test(fmText)) {
      fmText = fmText.replace(/archived_at:\s*[^\r\n]+/, `archived_at: ${archivedAtISO}`);
    } else {
      fmText = fmText.trimEnd() + `\narchived_at: ${archivedAtISO}\n`;
    }
  }

  const normalizedBlock = `---\n${fmText.trim()}\n---`;
  const finalBlock = eol === '\r\n' ? normalizedBlock.replace(/\n/g, '\r\n') : normalizedBlock;
  return content.replace(match[0], finalBlock);
}

function updateIndexForArchived(indexPath, conceptRelPath, newRelPath, title, desc) {
  if (!fs.existsSync(indexPath)) return;
  const rawContent = fs.readFileSync(indexPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  let content = rawContent.replace(/\r\n/g, '\n');

  // Remove existing link referencing conceptRelPath
  const targetPattern1 = `/${conceptRelPath}`;
  const targetPattern2 = conceptRelPath;
  const lines = content.split(/\r?\n/);
  const remainingLines = [];

  for (const line of lines) {
    if (!line.includes(`(${targetPattern1})`) && !line.includes(`(${targetPattern2})`)) {
      remainingLines.push(line);
    }
  }

  content = remainingLines.join('\n');

  // Now ensure ## Archived Concepts exists and append link
  const archiveHeading = '## Archived Concepts';
  const newLink = `- [${title || path.basename(conceptRelPath)}](/${newRelPath})${desc ? ` — ${desc}` : ''}`;

  if (content.includes(archiveHeading)) {
    const parts = content.split(archiveHeading);
    content = parts[0] + archiveHeading + '\n' + newLink + '\n' + parts[1].replace(/^\r?\n/, '');
  } else {
    content = content.trimEnd() + `\n\n${archiveHeading}\n${newLink}\n`;
  }

  fs.writeFileSync(indexPath, eol === '\r\n' ? content.replace(/\n/g, '\r\n') : content, 'utf8');
}

function updateIndexForDeleted(indexPath, conceptRelPath) {
  if (!fs.existsSync(indexPath)) return;
  const rawContent = fs.readFileSync(indexPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');
  const targetPattern1 = `/${conceptRelPath}`;
  const targetPattern2 = conceptRelPath;
  const lines = content.split(/\r?\n/);
  const remainingLines = lines.filter(line => {
    return !line.includes(`(${targetPattern1})`) && !line.includes(`(${targetPattern2})`);
  });
  const out = remainingLines.join('\n');
  fs.writeFileSync(indexPath, eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out, 'utf8');
}

function appendLogEntry(logPath, entries, dateStr) {
  if (!fs.existsSync(logPath)) return false;
  const rawContent = fs.readFileSync(logPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');
  const dateHeading = `## ${dateStr}`;
  const newEntriesText = entries.map(e => `- ${e}`).join('\n');
  let newContent;

  if (content.includes(dateHeading)) {
    const parts = content.split(dateHeading);
    newContent = parts[0] + dateHeading + '\n' + newEntriesText + '\n' + parts[1].replace(/^\r?\n/, '');
  } else {
    const firstHeadingMatch = content.match(/\n(## \d{4}-\d{2}-\d{2})/);
    if (firstHeadingMatch) {
      const idx = firstHeadingMatch.index;
      newContent = content.slice(0, idx) + `\n\n${dateHeading}\n${newEntriesText}\n` + content.slice(idx);
    } else {
      newContent = content.trimEnd() + `\n\n${dateHeading}\n${newEntriesText}\n`;
    }
  }

  fs.writeFileSync(logPath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return true;
}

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

function printHelp() {
  console.log(`
OKF Concept Pruner (okf-maintain --prune)
Automated lifecycle cleanup, archiving, and garbage collection for OKF bundles.

Usage:
  node okf-maintain/scripts/maintain.js --prune [options]
  node okf-maintain/scripts/prune.js [options]

Modes:
  --check, --dry-run     Audit bundle for prunable concepts without making modifications.
                         Exits with code 1 if prunable concepts are detected.
  --archive              Move prunable concepts to 'archive/' and mark deprecated (Default action).
  --delete               Permanently remove prunable concept files from disk.

Category Filters (default is all):
  --stale                Target concepts where 'stale_after' timestamp has passed.
  --deprecated           Target concepts with frontmatter 'status: deprecated'.
  --ghosts               Target concepts whose local 'resource', 'sources', or computation file no longer exists.
  --orphans              Target concepts with 0 inbound links (from index.md or other concepts).
  --all                  Target all prunable categories (Default).

Other Options:
  --bundle <path>        Custom bundle path (default: 'docs/okf' or 'okf').
  --json                 Output structured JSON.
  -h, --help             Show this help message.
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  const isCheck = args.includes('--check') || args.includes('--dry-run');
  const isDelete = args.includes('--delete');
  const outputJson = args.includes('--json');
  const withViz = args.includes('--viz');

  let filterStale = args.includes('--stale');
  let filterDeprecated = args.includes('--deprecated');
  let filterGhosts = args.includes('--ghosts');
  let filterOrphans = args.includes('--orphans');

  if (!filterStale && !filterDeprecated && !filterGhosts && !filterOrphans) {
    filterStale = true;
    filterDeprecated = true;
    filterGhosts = true;
    filterOrphans = true;
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    if (outputJson) {
      console.log(JSON.stringify({ success: false, error: `OKF bundle not found at: ${bundleRoot}` }));
    } else {
      console.error(`Error: OKF bundle not found at: ${bundleRoot}`);
    }
    process.exit(1);
  }

  const concepts = scanConcepts(bundleRoot, bundleRoot);
  const inboundCounts = buildInboundLinkCounts(concepts, bundleRoot);
  const now = Date.now();

  const candidates = [];

  for (const c of concepts) {
    const reasons = [];

    // 1. Stale check
    if (filterStale && c.fm.stale_after) {
      const staleTime = new Date(c.fm.stale_after).getTime();
      if (!isNaN(staleTime) && now >= staleTime) {
        reasons.push(`stale_after expired (${c.fm.stale_after})`);
      }
    }

    // 2. Deprecated check
    if (filterDeprecated && c.fm.status === 'deprecated') {
      reasons.push('status is deprecated');
    }

    // 3. Ghost / missing local resource check (§6.2 & §10.2)
    if (filterGhosts) {
      const checkLocalBound = (rawUri, kindLabel) => {
        const resolvedPath = resolveResourceLocalPath(rawUri, workspaceRoot, bundleRoot);
        if (resolvedPath && !fs.existsSync(resolvedPath)) {
          reasons.push(`missing local ${kindLabel} file '${path.relative(workspaceRoot, resolvedPath).replace(/\\/g, '/')}'`);
        }
      };

      if (c.fm.resource) {
        checkLocalBound(c.fm.resource, 'resource');
      }
      if (Array.isArray(c.fm.sources)) {
        for (const src of fmSources(c.fm.sources)) {
          const rawResource = typeof src === 'string' ? src : (src && src.resource);
          if (rawResource) {
            checkLocalBound(rawResource, 'source');
          }
        }
      }
      if (c.fm.computation) {
        checkLocalBound(c.fm.computation, 'computation');
      }
      if (c.fm.executor && c.fm.executor.resource) {
        checkLocalBound(c.fm.executor.resource, 'executor');
      }
      if (c.fm.attester && c.fm.attester.resource) {
        checkLocalBound(c.fm.attester.resource, 'attester');
      }
    }

    // 4. Orphan check
    if (filterOrphans) {
      const inbound = inboundCounts.get(c.relPath) || 0;
      if (inbound === 0) {
        reasons.push('orphaned (0 inbound links in bundle)');
      }
    }

    if (reasons.length > 0) {
      candidates.push({
        concept: c,
        reasons
      });
    }
  }

  // 5. Transitive orphan resolution: if pruning candidate concepts removes the only inbound links to other concepts
  if (filterOrphans) {
    const candidateSet = new Set(candidates.map(c => c.concept.relPath));
    const indexPath = path.join(bundleRoot, 'index.md');
    const indexLinkedTargets = new Set();
    if (fs.existsSync(indexPath)) {
      const indexLinks = extractLinks(fs.readFileSync(indexPath, 'utf8'));
      for (const l of indexLinks) {
        if (!l.target || l.target.startsWith('http://') || l.target.startsWith('https://')) continue;
        let t = l.target.startsWith('/') ? l.target.slice(1) : l.target;
        t = t.replace(/#.*$/, '');
        indexLinkedTargets.add(path.normalize(t).replace(/\\/g, '/'));
      }
    }

    let addedMore = true;
    while (addedMore) {
      addedMore = false;
      for (const c of concepts) {
        if (candidateSet.has(c.relPath)) continue;

        let activeInbound = indexLinkedTargets.has(c.relPath) ? 1 : 0;
        if (activeInbound === 0) {
          for (const other of concepts) {
            if (candidateSet.has(other.relPath) || other.relPath === c.relPath) continue;
            for (const l of other.links) {
              if (!l.target || l.target.startsWith('http://') || l.target.startsWith('https://')) continue;
              let targetRel = l.target.startsWith('/') ? l.target.slice(1) : path.normalize(path.join(path.dirname(other.relPath), l.target)).replace(/\\/g, '/');
              targetRel = targetRel.replace(/#.*$/, '');
              if (targetRel === c.relPath) {
                activeInbound++;
                break;
              }
            }
            if (activeInbound > 0) break;
          }
        }

        if (activeInbound === 0) {
          candidates.push({
            concept: c,
            reasons: ['orphaned (all inbound links pruned or 0 inbound links)']
          });
          candidateSet.add(c.relPath);
          addedMore = true;
        }
      }
    }
  }

  if (isCheck) {
    if (outputJson) {
      console.log(JSON.stringify({
        success: candidates.length === 0,
        bundleRoot,
        totalChecked: concepts.length,
        totalPrunable: candidates.length,
        candidates: candidates.map(item => ({
          relPath: item.concept.relPath,
          title: item.concept.fm.title || path.basename(item.concept.relPath),
          status: item.concept.fm.status || 'stable',
          reasons: item.reasons
        }))
      }, null, 2));
    } else {
      console.log(`\n=== OKF Prune Audit (${candidates.length} candidate(s) found) ===\n`);
      if (candidates.length === 0) {
        console.log('✔ Bundle is clean. No expired, deprecated, ghost, or orphaned concepts found.');
      } else {
        for (const item of candidates) {
          console.log(`- [${item.concept.fm.title || item.concept.relPath}] (${item.concept.relPath})`);
          item.reasons.forEach(r => console.log(`    ↳ Reason: ${r}`));
        }
        console.log(`\nRun 'node okf-maintain/scripts/maintain.js --prune' to archive or '--delete' to remove.`);
      }
    }
    process.exit(candidates.length === 0 ? 0 : 1);
  }

  // Execution: archive or delete
  const nowISO = new Date().toISOString();
  const dateStr = nowISO.split('T')[0];
  const logPath = path.join(bundleRoot, 'log.md');
  const indexPath = path.join(bundleRoot, 'index.md');
  const logEntries = [];
  const processed = [];

  const archiveRoot = path.join(bundleRoot, 'archive');

  for (const item of candidates) {
    const c = item.concept;
    if (isDelete) {
      fs.unlinkSync(c.fullPath);
      updateIndexForDeleted(indexPath, c.relPath);
      logEntries.push(`Pruned (deleted) concept \`${c.relPath}\` due to: ${item.reasons.join(', ')}.`);
      processed.push({ relPath: c.relPath, action: 'deleted', reasons: item.reasons });
    } else {
      // Archive mode
      const destPath = path.join(archiveRoot, c.relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });

      // Update frontmatter to status: deprecated and archived_at
      const updatedContent = updateFrontmatterStatus(c.content, 'deprecated', nowISO);
      fs.writeFileSync(destPath, updatedContent, 'utf8');
      fs.unlinkSync(c.fullPath);

      const newRelPath = path.relative(bundleRoot, destPath).replace(/\\/g, '/');
      updateIndexForArchived(indexPath, c.relPath, newRelPath, c.fm.title, c.fm.description);
      logEntries.push(`Pruned (archived) concept \`${c.relPath}\` to \`${newRelPath}\` due to: ${item.reasons.join(', ')}.`);
      processed.push({ relPath: c.relPath, action: 'archived', newRelPath, reasons: item.reasons });
    }
  }

  if (logEntries.length > 0) {
    appendLogEntry(logPath, logEntries, dateStr);
  }

  // Regenerate visualizer only when explicitly requested via --viz
  const siblingVizScript = path.resolve(__dirname, '..', '..', 'okf-visualize', 'scripts', 'visualize.js');
  const workspaceVizScript = path.join(workspaceRoot, 'okf-visualize', 'scripts', 'visualize.js');
  const vizScript = fs.existsSync(siblingVizScript) ? siblingVizScript : workspaceVizScript;
  if (withViz && fs.existsSync(vizScript)) {
    try {
      execFileSync(process.execPath, [vizScript, '--bundle', bundleRoot, '--no-open'], {
        cwd: workspaceRoot,
        stdio: 'ignore'
      });
    } catch (e) {}
  }

  if (outputJson) {
    console.log(JSON.stringify({
      success: true,
      bundleRoot,
      mode: isDelete ? 'delete' : 'archive',
      prunedCount: processed.length,
      processed
    }, null, 2));
  } else {
    console.log(`\n=== OKF Pruning Complete ===`);
    console.log(`Action: ${isDelete ? 'Permanently Deleted' : 'Archived'}`);
    console.log(`Processed: ${processed.length} concept(s)\n`);
    for (const p of processed) {
      console.log(`✔ ${p.relPath} -> ${p.action === 'archived' ? p.newRelPath : 'deleted'}`);
      p.reasons.forEach(r => console.log(`    ↳ ${r}`));
    }
    console.log(`\nUpdated index.md and recorded changes in log.md.`);
  }
}

function fmSources(sources) {
  return Array.isArray(sources) ? sources : [];
}

if (require.main === module) {
  main().catch(err => {
    console.error('Fatal error in okf-prune:', err);
    process.exit(1);
  });
}

module.exports = {
  scanConcepts,
  buildInboundLinkCounts,
  parseFrontmatter,
  updateFrontmatterStatus,
  updateIndexForArchived,
  updateIndexForDeleted,
  appendLogEntry
};
