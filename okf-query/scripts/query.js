const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const {
  SEARCH_STOPWORDS,
  GENERIC_SUBTOKEN_STOPWORDS,
  GENERIC_HEADER_RESCUE_STOPWORDS,
  extractCasePreservedTerms,
  tokenizeSearchQuery,
  expandCompoundSubTokens,
  stemToken,
  extractStemCounts,
  normalizeAliases,
  rankSearchMatches
} = require('./lib/search-ranker.js');
const {
  parseLogSections,
  formatRecentLogBlock,
  searchLogSections
} = require('./lib/log-query.js');

const {
  parseFrontmatter,
  detectRuntimeMetadata,
  resolveTelemetryPath,
  resolveTelemetryArchivePath,
  recordTelemetry,
  resolveResourceLocalPath
} = require('./lib/okf-core.js');



function getConceptBody(content) {
  return content.replace(/^---[\s\S]*?---\r?\n/, '');
}



function collectPrimaryResourceUris(fm) {
  const uris = [];
  if (!fm) return uris;
  if (fm.resource) uris.push(fm.resource);
  if (fm.computation) uris.push(fm.computation);
  if (fm.executor && fm.executor.resource) uris.push(fm.executor.resource);
  if (fm.attester && fm.attester.resource) uris.push(fm.attester.resource);
  return uris;
}

function collectSecondarySourceUris(fm) {
  const uris = [];
  if (!fm || !Array.isArray(fm.sources)) return uris;
  for (const src of fm.sources) {
    const rawResource = typeof src === 'string' ? src : (src && src.resource);
    if (rawResource) uris.push(rawResource);
  }
  return uris;
}

function collectConceptResourceUris(fm) {
  return [...collectPrimaryResourceUris(fm), ...collectSecondarySourceUris(fm)];
}

function scanConcepts(dir, bundleRoot, workspaceRoot, matches = []) {
  if (!fs.existsSync(dir)) return matches;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      scanConcepts(fullPath, bundleRoot, workspaceRoot, matches);
    } else if (stat.isFile() && file.endsWith('.md')) {
      if (file === 'index.md' || file === 'log.md') continue;
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        const fm = parseFrontmatter(content);
        const body = getConceptBody(content);
        if (fm) {
          matches.push({
            relativePath: path.relative(bundleRoot, fullPath).replace(/\\/g, '/'),
            absolutePath: fullPath,
            frontmatter: fm,
            body: body
          });
        }
      } catch (e) {}
    }
  }
  return matches;
}

function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  const dirIdx = args.indexOf('--dir');
  const optIdx = bundleIdx !== -1 ? bundleIdx : dirIdx;
  if (optIdx !== -1 && args[optIdx + 1]) {
    const candidate = path.resolve(cwd, args[optIdx + 1]);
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

const ROOT_HYGIENE_FILES = new Set([
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig',
  '.nvmrc', '.node-version', '.npmrc', '.yarnrc', '.yarnrc.yml',
  '.prettierignore', '.eslintignore', '.dockerignore', '.stylelintignore',
  'license', 'license.md', 'license.txt', 'skills-lock.json',
  'agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', '.clinerules'
]);
const GIT_HYGIENE_FILES = new Set(['.gitignore', '.gitattributes', '.gitmodules']);

const PLANNING_OR_SCRATCH_RE = /(?:^|\/)(?:docs\/superpowers|\.(?:superpowers|agents|claude|gemini|scratch)|scratch|scratchpad)\//i;
const OS_TEMP_PATH_RE = /(?:^|\/)(?:AppData\/Local\/Temp|private\/tmp|var\/folders)\//i;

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

function printHelp() {
  console.log(`
OKF Query (v0.2) — Context Retrieval & Prompt Injection Engine
Usage: node okf-query/scripts/query.js (--file <path[,path2,...]> | --search <query> | --log [N]) [options]

Modes:
  --file <path[,...]>    Retrieve concepts matching one or more file paths (comma/space-separated or repeated).
  --search <query>       Search active concepts by title, tags, description, resources, runtime, or body text.
  --log [N]              Retrieve the most recent N dated sections from log.md (default: 5, newest first).

Options:
  --include-log          Also search log.md entries when running --search <query>.
  --full                 Print full concept bodies without per-concept or secondary-source compaction.
  --budget <bytes>       Custom default total output budget in UTF-8 bytes (default: 9200, min: 2000).
  --bundle <path>        Custom OKF bundle path (default: 'docs/okf' or 'okf').
  -h, --help             Show this help message and exit.
`);
}

function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const fileIndex = args.indexOf('--file');
  const searchIndex = args.indexOf('--search');
  const logIndex = args.indexOf('--log');
  const includeLog = args.includes('--include-log');

  if (fileIndex === -1 && searchIndex === -1 && logIndex === -1) {
    console.error('Usage: node okf-query/scripts/query.js (--file <path> | --search <keyword> | --log [N])');
    process.exit(1);
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    console.error(`Error: OKF bundle not found.`);
    process.exit(1);
  }

  const forceFull = args.includes('--full');
  const budgetIdx = args.indexOf('--budget');
  const rawBudgetArg = (budgetIdx !== -1 && args[budgetIdx + 1]) ? args[budgetIdx + 1] : process.env.OKF_QUERY_MAX_BYTES;
  const parsedBudget = rawBudgetArg ? parseInt(rawBudgetArg, 10) : NaN;
  const DEFAULT_MAX_OUTPUT_BYTES = Number.isFinite(parsedBudget) && parsedBudget >= 2000 ? parsedBudget : 9200;

  if (logIndex !== -1 && fileIndex === -1 && searchIndex === -1) {
    const rawLimit = args[logIndex + 1] && !String(args[logIndex + 1]).startsWith('--')
      ? parseInt(args[logIndex + 1], 10)
      : NaN;
    const logLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? rawLimit : 5;
    const logPath = path.join(bundleRoot, 'log.md');
    const logRes = formatRecentLogBlock(logPath, logLimit, forceFull ? 64000 : DEFAULT_MAX_OUTPUT_BYTES);
    if (logRes.found) {
      console.log(logRes.text);
    } else {
      console.log('No log.md entries found in bundle.');
    }
    const durationMs = Date.now() - startTime;
    const outputBytes = logRes.found ? Buffer.byteLength(logRes.text + '\n', 'utf8') : 0;
    const anomalies = [];
    if (outputBytes > 40000) anomalies.push('context_bloat');
    if (durationMs > 2000) anomalies.push('slow_exec');
    recordTelemetry({
      skill: 'okf-query',
      workspaceRoot,
      mode: 'log',
      query: `--log ${logLimit}`,
      matchCount: logRes.entryCount,
      matchTiers: logRes.found ? ['log'] : [],
      outputBytes,
      durationMs,
      anomalies
    }, args);
    return;
  }

  const allConcepts = scanConcepts(bundleRoot, bundleRoot, workspaceRoot);
  const matchedEntries = [];
  const rawSearchArgs = [];
  if (searchIndex !== -1) {
    for (let i = searchIndex + 1; i < args.length; i++) {
      if (String(args[i]).startsWith('--')) break;
      rawSearchArgs.push(String(args[i]).trim());
    }
  }
  const rawSearchString = rawSearchArgs.filter(Boolean).join(' ');
  const searchKeyword = rawSearchString ? rawSearchString.toLowerCase().trim() : null;
  const searchTokens = searchKeyword ? tokenizeSearchQuery(searchKeyword) : [];
  const rawFileArgs = [];
  const missingQueriedFiles = [];

  if (fileIndex !== -1) {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--file') {
        let j = i + 1;
        while (j < args.length && !String(args[j]).startsWith('--')) {
          const val = Array.isArray(args[j]) ? args[j].join(',') : String(args[j]);
          const parts = val.split(',').map(s => s.trim()).filter(Boolean);
          rawFileArgs.push(...parts);
          j++;
        }
        i = j - 1;
      }
    }

    function matchSingleFile(rawFileArg) {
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

    const byRelPath = new Map();
    const tierPriority = { primary: 3, secondary: 2, directory: 1, 'root-config': 1 };
    for (const rawFileArg of rawFileArgs) {
      for (const entry of matchSingleFile(rawFileArg)) {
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
    matchedEntries.push(...primaries, ...others);
  } else if (searchIndex !== -1 && searchKeyword) {
    const chosen = rankSearchMatches(allConcepts, rawSearchString, collectConceptResourceUris);
    for (const item of chosen) {
      matchedEntries.push({ concept: item.concept, matchTier: 'search' });
    }
  }

  const logSearch = (includeLog && rawSearchString)
    ? searchLogSections(
      path.join(bundleRoot, 'log.md'),
      rawSearchString,
      8,
      forceFull ? 16000 : Math.min(2500, Math.floor(DEFAULT_MAX_OUTPUT_BYTES * 0.3))
    )
    : null;

  const effectiveQueryLabel = fileIndex !== -1 ? rawFileArgs.join(',') : rawSearchString;
  if (matchedEntries.length === 0) {
    if (logSearch && logSearch.found) {
      console.log(logSearch.text);
      const durationMs = Date.now() - startTime;
      const outputBytes = Buffer.byteLength(logSearch.text + '\n', 'utf8');
      const anomalies = durationMs > 2000 ? ['slow_exec'] : [];
      recordTelemetry({
        skill: 'okf-query',
        workspaceRoot,
        mode: 'search',
        query: effectiveQueryLabel,
        matchCount: logSearch.matches.length,
        matchTiers: ['log'],
        outputBytes,
        durationMs,
        anomalies
      }, args);
      return;
    }
    const isAllRootHygiene = fileIndex !== -1 && rawFileArgs.length > 0 && rawFileArgs.every(f => isRootHygieneFile(f, workspaceRoot));
    if (fileIndex !== -1) {
      const relTarget = path.relative(workspaceRoot, path.resolve(workspaceRoot, rawFileArgs[0] || args[fileIndex + 1] || '')).replace(/\\/g, '/');
      if (isAllRootHygiene) {
        console.log(`No matching OKF concepts found for file: ${relTarget} (repository hygiene/config file — no concept binding required)`);
      } else {
        console.log(`No matching OKF concepts found for file: ${relTarget}`);
        console.log(`Tip: Try searching by keyword: node okf-query/scripts/query.js --search <module-or-topic>`);
        console.log(`Or inspect the catalog index at: ${fs.existsSync(path.join(bundleRoot, 'index.md')) ? path.relative(workspaceRoot, path.join(bundleRoot, 'index.md')).replace(/\\/g, '/') : 'docs/okf/index.md'}`);
      }
    } else if (rawSearchString) {
      console.log(`No matching OKF concepts found for search: ${rawSearchString}`);
    } else {
      console.log('No matching OKF concepts found.');
    }
    const durationMs = Date.now() - startTime;
    const anomalies = isAllRootHygiene ? [] : ['query_miss'];
    if (durationMs > 2000) anomalies.push('slow_exec');
    recordTelemetry({
      skill: 'okf-query',
      workspaceRoot,
      mode: fileIndex !== -1 ? 'file' : 'search',
      query: effectiveQueryLabel,
      matchCount: 0,
      matchTiers: [],
      outputBytes: 0,
      durationMs,
      anomalies
    }, args);
    return;
  }

  const MAX_CONCEPT_CHARS = 12000;
  const MAX_FULL_SEARCH_BODY_CHARS = 32000;
  const MAX_FILE_FULL_CONCEPTS = 3;
  const MAX_SEARCH_FULL_CONCEPTS = 5;
  const MAX_DISPLAYED_MATCHES = 10;
  const isMultiSearchFull = forceFull && searchIndex !== -1 && matchedEntries.length > 1;
  let totalBodyCharsPrinted = 0;

  function sliceToUtf8Bytes(str, maxBytes) {
    if (!str || maxBytes <= 0) return '';
    if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
    let low = 0;
    let high = Math.min(str.length, maxBytes);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    // Avoid splitting a UTF-16 surrogate pair
    if (low > 0 && low < str.length) {
      const code = str.charCodeAt(low - 1);
      if (code >= 0xd800 && code <= 0xdbff) low--;
    }
    let cut = str.slice(0, low);
    // Prefer breaking cleanly on a newline near the end of the slice
    const lastNl = cut.lastIndexOf('\n');
    if (lastNl > Math.floor(low * 0.78)) {
      cut = cut.slice(0, lastNl);
    }
    return cut;
  }

  function buildBoundedToc(sections, maxTocBytes) {
    const headings = sections
      .filter(s => s.heading !== '(Introduction)')
      .map(s => '  ' + s.heading);
    if (headings.length === 0) return '';
    const fullToc = headings.join('\n');
    if (Buffer.byteLength(fullToc, 'utf8') <= maxTocBytes) return fullToc;
    const kept = [];
    let used = 0;
    for (let i = 0; i < headings.length; i++) {
      const lineBytes = Buffer.byteLength(headings[i] + '\n', 'utf8');
      if (kept.length > 0 && used + lineBytes + 32 > maxTocBytes) {
        kept.push(`  ... (+${headings.length - i} more sections)`);
        break;
      }
      kept.push(headings[i]);
      used += lineBytes;
    }
    return kept.join('\n');
  }

  function formatConceptBody(concept, maxBytes = MAX_CONCEPT_CHARS) {
    const trimmed = concept.body.trim();
    const trimmedBytes = Buffer.byteLength(trimmed, 'utf8');
    if ((forceFull && !isMultiSearchFull) || trimmedBytes <= maxBytes) {
      return trimmed;
    }

    const lines = trimmed.split(/\r?\n/);
    const sections = [];
    let current = { heading: '(Introduction)', lines: [] };
    for (const line of lines) {
      if (/^#{1,3}\s+/.test(line)) {
        if (current.lines.length > 0 || current.heading !== '(Introduction)') {
          sections.push(current);
        }
        current = { heading: line.trim(), lines: [line] };
      } else {
        current.lines.push(line);
      }
    }
    if (current.lines.length > 0) sections.push(current);

    const maxTocBytes = Math.max(240, Math.min(1400, Math.floor(maxBytes * 0.25)));
    const toc = buildBoundedToc(sections, maxTocBytes);

    if (searchKeyword) {
      const subToks = extractCasePreservedTerms(rawSearchString).flatMap(expandCompoundSubTokens);
      const allSectionTokens = Array.from(new Set([...searchTokens, ...subToks]));

      let matchingSections = sections
        .map((s, order) => {
          const headLower = s.heading.toLowerCase();
          const bodyLower = s.lines.join('\n').toLowerCase();
          let score = 0;
          if (headLower.includes(searchKeyword)) score += 20;
          else if (bodyLower.includes(searchKeyword)) score += 10;
          for (const tok of allSectionTokens) {
            if (headLower.includes(tok)) score += 3;
            else if (bodyLower.includes(tok)) score += 1;
          }
          return { section: s, order, score };
        })
        .filter(item => item.score > 0);

      if (matchingSections.length > 0) {
        matchingSections.sort((a, b) => (b.score - a.score) || (a.order - b.order));
        const prefix = `[Concept Outline (${concept.relativePath})]\n${toc}\n\n[Matching Sections for "${rawSearchString}"]\n`;
        const suffix = `\n\n(Note: Showing matching sections from ${concept.relativePath} [${trimmed.length} chars total]. Pass --full to print entire concept.)`;
        const availExcerptBytes = maxBytes - Buffer.byteLength(prefix + suffix, 'utf8');
        if (availExcerptBytes >= 280) {
          const picked = [];
          let usedBytes = 0;
          const sep = '\n\n---\n\n';
          const sepBytes = Buffer.byteLength(sep, 'utf8');
          for (const item of matchingSections) {
            const secText = item.section.lines.join('\n').trim();
            const secBytes = Buffer.byteLength(secText, 'utf8');
            const needed = picked.length > 0 ? sepBytes + secBytes : secBytes;
            if (usedBytes + needed <= availExcerptBytes) {
              picked.push(secText);
              usedBytes += needed;
            } else {
              const remainingForSection = availExcerptBytes - usedBytes - (picked.length > 0 ? sepBytes : 0);
              const trimNote = '\n... [Section truncated; pass --full]';
              const minUseful = picked.length === 0 ? 120 : 500;
              const trimBudget = remainingForSection - Buffer.byteLength(trimNote, 'utf8');
              if (trimBudget >= minUseful) {
                picked.push(sliceToUtf8Bytes(secText, trimBudget) + trimNote);
                usedBytes = availExcerptBytes;
              }
              break;
            }
          }
          if (picked.length > 0) {
            return `${prefix}${picked.join(sep)}${suffix}`;
          }
        }
      }
    }

    const truncSuffix = `\n\n... [Truncated at ${maxBytes}B of ${trimmedBytes}B from ${concept.relativePath}. Pass --full or read ${concept.relativePath} directly for remaining sections]${toc ? `\nSection Outline:\n${toc}` : ''}`;
    const availHeadBytes = Math.max(160, maxBytes - Buffer.byteLength(truncSuffix, 'utf8'));
    return `${sliceToUtf8Bytes(trimmed, availHeadBytes)}${truncSuffix}`;
  }

  function buildConceptHeaderLines(c, includeFullMeta) {
    const headerLines = [
      `[Concept: ${c.frontmatter.title || c.relativePath}]`,
      `File:        ${c.relativePath}`,
      `Type:        ${c.frontmatter.type}`
    ];
    if (includeFullMeta) {
      if (c.frontmatter.description) headerLines.push(`Description: ${c.frontmatter.description}`);
      if (c.frontmatter.resource)    headerLines.push(`Resource:    ${c.frontmatter.resource}`);
      const secondaryUris = collectSecondarySourceUris(c.frontmatter);
      if (secondaryUris.length > 0) {
        const previewUris = secondaryUris.slice(0, 8);
        const moreSuffix = secondaryUris.length > 8 ? ` (+${secondaryUris.length - 8} more)` : '';
        headerLines.push(`Sources:     ${previewUris.join(', ')}${moreSuffix}`);
      }
      if (c.frontmatter.runtime)     headerLines.push(`Runtime:     ${c.frontmatter.runtime}`);
      if (c.frontmatter.computation) headerLines.push(`Computation: ${c.frontmatter.computation}`);
      if (c.frontmatter.tags)        headerLines.push(`Tags:        ${c.frontmatter.tags.join(', ')}`);
      if (c.frontmatter.status)      headerLines.push(`Status:      ${c.frontmatter.status}`);
      if (c.frontmatter.stale_after) headerLines.push(`Stale After: ${c.frontmatter.stale_after}`);

      let trustTier = 'unverified';
      if (c.frontmatter.verified) {
        const verifications = Array.isArray(c.frontmatter.verified) ? c.frontmatter.verified : [c.frontmatter.verified];
        const hasHuman = verifications.some(v => v && v.by && String(v.by).startsWith('human:'));
        trustTier = hasHuman ? 'human-reviewed' : 'machine-confirmed';
      }
      headerLines.push(`Trust Tier:  ${trustTier}`);
    }
    return headerLines;
  }

  function buildCompactNoticeLine(entry, idx, totalCount, withinCountBudget) {
    const c = entry.concept;
    if (!isMultiSearchFull && !withinCountBudget && entry.matchTier === 'search') {
      return `(Additional search match [${idx + 1} of ${totalCount}]. Query --file ${c.relativePath} --full or read ${c.relativePath} for full concept body.)`;
    }
    if (!isMultiSearchFull && !withinCountBudget) {
      return `(Matched via secondary sources: binding [${idx + 1} of ${totalCount}]. Read ${c.relativePath} or pass --full for full concept body.)`;
    }
    return `(Omitted full body to stay within cumulative context budget [${idx + 1} of ${totalCount}]. Query --file ${c.relativePath} --full or read ${c.relativePath} for full concept body.)`;
  }

  function estimateCompactEntryBytes(entry, idx, totalCount) {
    const c = entry.concept;
    const within =
      entry.matchTier === 'search'
        ? idx < MAX_SEARCH_FULL_CONCEPTS
        : (entry.matchTier === 'primary' || idx < MAX_FILE_FULL_CONCEPTS);
    const lines = [
      ...buildConceptHeaderLines(c, false),
      '----------------------------------------',
      buildCompactNoticeLine(entry, idx, totalCount, within),
      '\n========================================\n'
    ];
    return Buffer.byteLength(lines.join('\n') + '\n', 'utf8');
  }

  // Format and output matched concepts
  let outputBytes = 0;
  const origConsoleLog = console.log;
  console.log = (...logArgs) => {
    outputBytes += Buffer.byteLength(logArgs.map(String).join(' ') + '\n', 'utf8');
    origConsoleLog(...logArgs);
  };
  console.log(`=== OKF CONTEXT BLOCK (${matchedEntries.length} concept(s) found) ===\n`);
  if (missingQueriedFiles.length > 0) {
    console.log(`Note: Queried path(s) not found on disk: ${missingQueriedFiles.join(', ')} (matched via fallback/directory — check Resource/Sources below for exact file paths).\n`);
  }
  const displayedCount = forceFull ? matchedEntries.length : Math.min(matchedEntries.length, MAX_DISPLAYED_MATCHES);
  let omittedFooterText = '';
  if (matchedEntries.length > displayedCount) {
    const remainingEntries = matchedEntries.slice(displayedCount);
    const previewRemaining = remainingEntries.slice(0, 15).map(e => `  - ${e.concept.relativePath} (${e.concept.frontmatter.title || e.concept.frontmatter.type || 'Concept'})`);
    const extraTail = remainingEntries.length > 15 ? `\n  ... and ${remainingEntries.length - 15} more.` : '';
    omittedFooterText = `Additional matches omitted for context budget (${remainingEntries.length} more):\n${previewRemaining.join('\n')}${extraTail}\n\n========================================\n`;
  }
  const logSearchBytes = (logSearch && logSearch.found) ? Buffer.byteLength(logSearch.text + '\n', 'utf8') : 0;
  const omittedFooterBytes = (omittedFooterText ? Buffer.byteLength(omittedFooterText + '\n', 'utf8') : 0) + logSearchBytes;
  const compactEntryBytesList = [];
  for (let i = 0; i < displayedCount; i++) {
    compactEntryBytesList.push(estimateCompactEntryBytes(matchedEntries[i], i, matchedEntries.length));
  }
  const dividerAndFooterBytes = Buffer.byteLength('----------------------------------------\n\n========================================\n\n', 'utf8');

  for (let idx = 0; idx < displayedCount; idx++) {
    const entry = matchedEntries[idx];
    const c = entry.concept;
    const withinCountBudget =
      entry.matchTier === 'search'
        ? idx < MAX_SEARCH_FULL_CONCEPTS
        : (entry.matchTier === 'primary' || idx < MAX_FILE_FULL_CONCEPTS);

    let trailingReservedBytes = omittedFooterBytes;
    for (let j = idx + 1; j < displayedCount; j++) {
      trailingReservedBytes += compactEntryBytesList[j];
    }
    const fullHeaderLines = buildConceptHeaderLines(c, true);
    const fullHeaderBytes = Buffer.byteLength(fullHeaderLines.join('\n') + '\n', 'utf8') + dividerAndFooterBytes;
    const remainingOutputBytes = DEFAULT_MAX_OUTPUT_BYTES - outputBytes - fullHeaderBytes - trailingReservedBytes;
    const remainingFullSearchBudget = MAX_FULL_SEARCH_BODY_CHARS - totalBodyCharsPrinted;

    const shouldPrintFull = isMultiSearchFull
      ? (idx === 0 || remainingFullSearchBudget >= 1500)
      : (forceFull || (withinCountBudget && (idx === 0 || remainingOutputBytes >= 750)));

    const headerLinesToPrint = shouldPrintFull ? fullHeaderLines : buildConceptHeaderLines(c, false);
    for (const hLine of headerLinesToPrint) {
      console.log(hLine);
    }

    console.log(`----------------------------------------`);
    if (shouldPrintFull) {
      let perConceptBudget;
      if (isMultiSearchFull) {
        perConceptBudget = idx === 0 ? MAX_FULL_SEARCH_BODY_CHARS : Math.max(1500, remainingFullSearchBudget);
      } else if (forceFull) {
        perConceptBudget = MAX_CONCEPT_CHARS;
      } else if (displayedCount === 1) {
        perConceptBudget = Math.max(1200, remainingOutputBytes);
      } else if (idx === 0) {
        const nextEntry = matchedEntries[1];
        const nextWithin =
          nextEntry.matchTier === 'search'
            ? 1 < MAX_SEARCH_FULL_CONCEPTS
            : (nextEntry.matchTier === 'primary' || 1 < MAX_FILE_FULL_CONCEPTS);
        if (nextWithin && remainingOutputBytes > 2400) {
          const nextBodyBytes = Buffer.byteLength(nextEntry.concept.body.trim(), 'utf8');
          const reserveForNext = Math.min(nextBodyBytes + 400, Math.floor(remainingOutputBytes * 0.42));
          perConceptBudget = Math.max(1600, remainingOutputBytes - reserveForNext);
        } else {
          perConceptBudget = Math.max(1200, remainingOutputBytes);
        }
      } else {
        perConceptBudget = Math.max(700, remainingOutputBytes);
      }
      const renderedBody = formatConceptBody(c, perConceptBudget);
      totalBodyCharsPrinted += renderedBody.length;
      console.log(renderedBody);
    } else {
      console.log(buildCompactNoticeLine(entry, idx, matchedEntries.length, withinCountBudget));
    }
    console.log(`\n========================================\n`);
  }
  if (omittedFooterText) {
    console.log(omittedFooterText);
  }
  if (logSearch && logSearch.found) {
    console.log(logSearch.text);
  }
  console.log = origConsoleLog;

  const durationMs = Date.now() - startTime;
  const matchTiers = Array.from(new Set(matchedEntries.map(e => e.fallback || e.matchTier)));
  const anomalies = [];
  if (matchTiers.some(t => t === 'fallback-suffix' || t === 'fallback-basename' || t === 'directory')) {
    anomalies.push('fallback_used');
  }
  if (outputBytes > 40000) anomalies.push('context_bloat');
  if (durationMs > 2000) anomalies.push('slow_exec');
  recordTelemetry({
    skill: 'okf-query',
    workspaceRoot,
    mode: fileIndex !== -1 ? 'file' : 'search',
    query: effectiveQueryLabel,
    matchCount: matchedEntries.length,
    matchTiers,
    matchedConcepts: matchedEntries.slice(0, 10).map(e => ({
      file: e.concept.relativePath,
      tier: e.fallback || e.matchTier,
      bytes: Buffer.byteLength(e.concept.body || '', 'utf8')
    })),
    outputBytes,
    durationMs,
    anomalies
  }, args);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  scanConcepts,
  collectConceptResourceUris,
  collectPrimaryResourceUris,
  collectSecondarySourceUris,
  tokenizeSearchQuery,
  expandCompoundSubTokens,
  stemToken,
  rankSearchMatches,
  ROOT_HYGIENE_FILES,
  isRootHygieneFile,
  recordTelemetry,
  parseLogSections,
  formatRecentLogBlock,
  searchLogSections
};
