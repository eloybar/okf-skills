const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const {
  tokenizeSearchQuery,
  expandCompoundSubTokens,
  stemToken,
  rankSearchMatches
} = require('./lib/search-ranker.js');
const {
  parseLogSections,
  formatRecentLogBlock,
  searchLogSections
} = require('./lib/log-query.js');
const { matchFileTargets } = require('./lib/file-matcher.js');
const { formatQueryContextBlock } = require('./lib/output-budgeter.js');

const {
  parseFrontmatter,
  getConceptBody,
  walkConceptFiles,
  collectConceptResourceUris,
  ROOT_HYGIENE_FILES,
  isRootHygieneFile,
  debugLog,
  resolveWorkspaceAndBundle: resolveWorkspaceAndBundleCore,
  recordTelemetry
} = require('./lib/okf-core.js');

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

function scanConcepts(dir, bundleRoot, workspaceRoot, matches = []) {
  for (const fullPath of walkConceptFiles(dir, bundleRoot)) {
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
    } catch (e) {
      debugLog('query-scanConcepts', e);
    }
  }
  return matches;
}

function resolveWorkspaceAndBundle(args) {
  return resolveWorkspaceAndBundleCore(args, {
    flags: ['--bundle', '--dir'],
    allowPositional: false
  });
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

    const matchRes = matchFileTargets({
      rawFileArgs,
      allConcepts,
      workspaceRoot,
      bundleRoot,
      collectPrimaryResourceUris,
      collectSecondarySourceUris
    });
    missingQueriedFiles.push(...matchRes.missingQueriedFiles);
    matchedEntries.push(...matchRes.matchedEntries);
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

  const { text: formattedText, outputBytes } = formatQueryContextBlock({
    matchedEntries,
    missingQueriedFiles,
    forceFull,
    isSearchMode: searchIndex !== -1,
    maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
    searchKeyword,
    rawSearchString,
    searchTokens,
    logSearch,
    collectSecondarySourceUris
  });
  console.log(formattedText);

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
