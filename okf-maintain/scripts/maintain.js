const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync } = require('child_process');

// === BEGIN OKF SHARED TELEMETRY CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
let _okfCachedVersion;

function detectRuntimeMetadata() {
  if (_okfCachedVersion === undefined) {
    _okfCachedVersion = null;
    try {
      const pkgCandidates = [
        path.resolve(__dirname, '..', '..', 'package.json'),
        path.resolve(__dirname, '..', 'package.json')
      ];
      for (const pkgPath of pkgCandidates) {
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (pkg && pkg.version) {
            _okfCachedVersion = String(pkg.version).trim();
            break;
          }
        }
      }
      if (!_okfCachedVersion) {
        const skillMd = path.resolve(__dirname, '..', 'SKILL.md');
        if (fs.existsSync(skillMd)) {
          const m = fs.readFileSync(skillMd, 'utf8').match(/^version:\s*([0-9.]+)/m);
          if (m) _okfCachedVersion = m[1];
        }
      }
    } catch (e) {}
  }

  const conversationId =
    process.env.ANTIGRAVITY_CONVERSATION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    process.env.OKF_CONVERSATION_ID ||
    null;
  const runtime = (process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_LS_ADDRESS)
    ? 'antigravity'
    : ((process.env.CLAUDE_SESSION_ID || process.env.CLAUDE_CONFIG_DIR || process.env.CLAUDECODE)
      ? 'claude-code'
      : 'cli');
  const model =
    process.env.OKF_MODEL ||
    process.env.ANTIGRAVITY_MODEL ||
    process.env.ANTHROPIC_MODEL ||
    null;

  return {
    conversationId,
    runtime,
    model,
    okfVersion: _okfCachedVersion
  };
}

function resolveTelemetryPath(args = []) {
  if (process.env.OKF_DISABLE_TELEMETRY === '1' || process.env.OKF_INTERNAL_CALL === '1') return null;
  const idx = args.indexOf('--telemetry');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_PATH) return path.resolve(process.env.OKF_TELEMETRY_PATH);
  try {
    const cwdNorm = path.resolve(process.cwd()).toLowerCase();
    const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
    if (cwdNorm.startsWith(tmpNorm)) return null;
  } catch (e) {}
  return path.join(os.homedir(), '.okf', 'telemetry.jsonl');
}

function resolveTelemetryArchivePath(args = []) {
  if (
    process.env.OKF_DISABLE_TELEMETRY === '1' ||
    process.env.OKF_INTERNAL_CALL === '1' ||
    process.env.OKF_DISABLE_TELEMETRY_ARCHIVE === '1'
  ) return null;
  const idx = args.indexOf('--telemetry-archive');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_ARCHIVE_PATH) return path.resolve(process.env.OKF_TELEMETRY_ARCHIVE_PATH);
  const telPath = resolveTelemetryPath(args);
  if (!telPath) return null;
  return path.join(path.dirname(telPath), 'warehouse', 'telemetry-archive.jsonl');
}

function recordTelemetry(entry, args = []) {
  const telPath = resolveTelemetryPath(args);
  const archivePath = resolveTelemetryArchivePath(args);
  if (!telPath && !archivePath) return;

  const meta = detectRuntimeMetadata();
  const payload = { timestamp: new Date().toISOString() };
  if (meta.conversationId) payload.conversationId = meta.conversationId;
  if (meta.runtime) payload.runtime = meta.runtime;
  if (meta.model) payload.model = meta.model;
  if (meta.okfVersion) payload.okfVersion = meta.okfVersion;
  Object.assign(payload, entry);
  const line = JSON.stringify(payload) + '\n';

  if (telPath) {
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(telPath, line, 'utf8');
    } catch (e) {}
  }
  if (archivePath && archivePath !== telPath) {
    try {
      const archDir = path.dirname(archivePath);
      if (!fs.existsSync(archDir)) fs.mkdirSync(archDir, { recursive: true });
      fs.appendFileSync(archivePath, line, 'utf8');
    } catch (e) {}
  }
}
// === END OKF SHARED TELEMETRY CORE ===

const { createTelemetryNudge } = require('./lib/telemetry-nudge.js');
const { createGitDrift } = require('./lib/git-drift.js');
const { createFrontier } = require('./lib/frontier.js');
const { createVerifier } = require('./lib/verify.js');
const { createDriftAnalyzer } = require('./lib/drift-analyzer.js');
const { isLogArchiveFile, rotateLogFile } = require('./lib/log-rotation.js');
const {
  TARGET_STEERING_VERSION,
  compareVersions,
  resolveSkillsBase,
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings
} = require('./lib/steering.js');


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

function isReservedBundleFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  if (isLogArchiveFile(filePath, bundleRoot)) return true;
  const absFile = path.resolve(filePath).toLowerCase();
  const absBundle = path.resolve(bundleRoot).toLowerCase();
  if (!absFile.startsWith(absBundle + path.sep)) return false;
  const base = path.basename(absFile);
  return base === 'log.md' || base === 'index.md' || base === 'viz.html';
}

const {
  ROOT_HYGIENE_FILES,
  isRootHygieneQueryTarget,
  checkSessionAnomaliesForNudge,
  fileUriToPath,
  evaluateSkillsPerformance
} = createTelemetryNudge({ resolveTelemetryPath });

const {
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
  hasConceptSemanticEdit
} = createGitDrift({ parseFrontmatter, isReservedBundleFile });

const {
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
} = createFrontier({ parseFrontmatter, resolveResourceLocalPath });

const {
  updateConceptTimestamp,
  resolveDefaultVerifierActor,
  parseStaleAfterSpec,
  updateConceptVerification,
  resolveConceptTargetFile,
  verifyConcepts
} = createVerifier({ parseFrontmatter, walkConceptFiles, appendLogEntry });

const {
  analyzeConceptDrift,
  resolveDriftGuardApprovals
} = createDriftAnalyzer({
  parseFrontmatter,
  resolveResourceLocalPath,
  isReservedBundleFile,
  getEffectiveConceptTime,
  isCoModifiedInLatestCommit,
  getResourceEffectiveModifiedISO,
  hasConceptSemanticEdit
});

function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  let rawBundleArg = (bundleIdx !== -1 && args[bundleIdx + 1]) ? args[bundleIdx + 1] : null;
  const hasPositionalModeFlag = args.some(a =>
    a === '--verify' || a === '--stale-after' || a === '--clear-stale' || a === '--evaluate'
  );
  if (!rawBundleArg && !hasPositionalModeFlag) {
    const valueFlags = new Set([
      '--bundle', '--actor', '--by', '--stale-after', '--telemetry',
      '--brain-dir', '--user', '--agent', '--home', '--source', '--ack-reason',
      '--keep-dates', '--max-kb'
    ]);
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

const {
  installHooks,
  parseHookTargets
} = require('./lib/hooks-installer.js');

function findBundlesOnOtherBranches(workspaceRoot) {
  const hints = [];
  try {
    const branchesOut = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (!branchesOut) return hints;
    for (const branch of branchesOut.split(/\r?\n/)) {
      const b = branch.trim();
      if (!b) continue;
      for (const candidate of ['docs/okf/index.md', 'okf/index.md']) {
        try {
          execFileSync('git', ['cat-file', '-e', `${b}:${candidate}`], {
            cwd: workspaceRoot,
            stdio: ['ignore', 'ignore', 'ignore']
          });
          const bundleDir = candidate.replace(/\/index\.md$/, '');
          hints.push({ branch: b, bundlePath: bundleDir });
        } catch (e) {}
      }
    }
  } catch (e) {}
  return hints;
}

function printHelp() {
  console.log(`
OKF Maintain (v0.2) — Drift Sync, Concept Verification, Pruning & Skill Updater
Usage: node okf-maintain/scripts/maintain.js [options]

Modes:
  (default)                        Sync drifted concept timestamps, index.md frontier, and log.md (warns on outdated steering unless --sync-steering).
  --check                          Audit mode: preview drift, unindexed concepts, and frontier without mutating files.
  --verify [<concept>...]          Stamp verified: [{ by, at }] on target concepts (or --all-stale / --all).
  --stale-after <days>d|YYYY-MM-DD Set or roll forward stale_after expiration (or 'none' / --clear-stale to remove).
  --prune [prune-options]          Delegate to lifecycle garbage collection (pass --prune --help for details).
  --upgrade [upgrade-options]      Upgrade v0.1 bundles to v0.2 (pass --upgrade --help for details).
  --skills, --upgrade --skills     Pull latest OKF skills from Git and sync all local/global agent skill folders.
  --rotate-log                     Archive older log.md date sections into archive/log-YYYY-MM.md.
  --install-hooks [targets]        Install deterministic OKF hooks (git|claude|antigravity|all; default: all).
  --evaluate [<id> | --latest]     Audit session transcript and passive CLI telemetry.

Options:
  --by, --actor <actor>            Actor identifier for --verify (default: process:okf-maintain -> machine-confirmed; pass human:<id> only on explicit human sign-off).
  --all-stale                      Target all concepts whose stale_after deadline has expired (with --verify).
  --all                            Target all active concepts in the bundle (with --verify).
  --clear-stale                    Remove stale_after from target concept frontmatter.
  --keep-dates <N>                 Number of newest date sections to retain in log.md (default: 10, with --rotate-log).
  --max-kb <N>                     Byte threshold in KB before --rotate-log rotates (default: 32).
  --force                          Rotate log.md even if under --max-kb threshold (with --rotate-log).
  --dry-run                        Alias for --check preview mode.
  --sync-steering                  Rewrite outdated OKF steering notices (AGENTS.md, CLAUDE.md, etc.) to current version.
  --scope <project|user>           Hook install scope for claude/antigravity (default: project, with --install-hooks).
  --viz                            Regenerate interactive viz.html graph after sync.
  --ack-no-doc-change              Explicitly acknowledge drifted concept(s) require no prose edit and refresh generated.at.
  --ack-reason "<text>"            Optional reason recorded in log.md alongside --ack-no-doc-change.
  --bundle <path>                  Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --json                           Emit structured JSON output.
  -h, --help                       Show this help message and exit.
`);
}

async function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  const isCheckMode = args.includes('--check');
  const isJson = args.includes('--json');
  const withViz = args.includes('--viz');
  const syncSteering = args.includes('--sync-steering');
  const ackNoDocChange = args.includes('--ack-no-doc-change');
  const ackReasonIdx = args.indexOf('--ack-reason');
  const ackReason = (ackReasonIdx !== -1 && args[ackReasonIdx + 1] && !args[ackReasonIdx + 1].startsWith('--'))
    ? args[ackReasonIdx + 1]
    : null;

  if (args.includes('--prune')) {
    const pruneArgs = args.filter(a => a !== '--prune');
    const pruneScript = path.join(__dirname, 'prune.js');
    try {
      execFileSync(process.execPath, [pruneScript, ...pruneArgs], { stdio: 'inherit' });
      process.exit(0);
    } catch (e) {
      process.exit(typeof e.status === 'number' ? e.status : 1);
    }
  }

  if (args.includes('--upgrade') || args.includes('--upgrade-skills') || args.includes('--skills')) {
    const upgradeArgs = args
      .map(a => (a === '--upgrade-skills' ? '--skills' : a))
      .filter(a => a !== '--upgrade');
    const upgradeScript = path.join(__dirname, 'upgrade.js');
    try {
      execFileSync(process.execPath, [upgradeScript, ...upgradeArgs], { stdio: 'inherit' });
      process.exit(0);
    } catch (e) {
      process.exit(typeof e.status === 'number' ? e.status : 1);
    }
  }

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('--rotate-log')) {
    const { bundleRoot } = resolveWorkspaceAndBundle(args);
    const keepIdx = args.indexOf('--keep-dates');
    const keepDates = (keepIdx !== -1 && args[keepIdx + 1]) ? parseInt(args[keepIdx + 1], 10) : 10;
    const maxKbIdx = args.indexOf('--max-kb');
    const maxBytes = (maxKbIdx !== -1 && args[maxKbIdx + 1]) ? parseInt(args[maxKbIdx + 1], 10) * 1024 : 32768;
    const rotCheck = isCheckMode || args.includes('--dry-run');
    const rotForce = args.includes('--force');
    const res = rotateLogFile(bundleRoot, {
      keepDates: Number.isFinite(keepDates) && keepDates >= 1 ? keepDates : 10,
      maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 32768,
      force: rotForce,
      checkOnly: rotCheck
    });
    if (isJson) {
      console.log(JSON.stringify({ success: true, bundleRoot, ...res }, null, 2));
    } else if (!res.rotated) {
      console.log(`OKF log.md rotation skipped (${res.reason}; ${Math.round(res.beforeBytes / 1024 * 10) / 10} KB, ${res.keptDates} date(s)).`);
    } else {
      const verb = rotCheck ? 'Would rotate' : 'Rotated';
      console.log(`${verb} log.md: archived ${res.archivedDates} date(s) into ${res.archiveFiles.join(', ')}; kept ${res.keptDates} date(s) (${(res.beforeBytes / 1024).toFixed(1)} KB -> ${(res.afterBytes / 1024).toFixed(1)} KB).`);
    }
    process.exit(0);
  }

  if (args.includes('--install-hooks')) {
    const { workspaceRoot } = resolveWorkspaceAndBundle(args);
    const ihIdx = args.indexOf('--install-hooks');
    const targetIdx = args.indexOf('--target');
    let rawTargets = null;
    if (args[ihIdx + 1] && !args[ihIdx + 1].startsWith('--')) {
      rawTargets = args[ihIdx + 1];
    } else if (targetIdx !== -1 && args[targetIdx + 1] && !args[targetIdx + 1].startsWith('--')) {
      rawTargets = args[targetIdx + 1];
    }
    const scopeIdx = args.indexOf('--scope');
    const scope = (scopeIdx !== -1 && args[scopeIdx + 1] && !args[scopeIdx + 1].startsWith('--'))
      ? args[scopeIdx + 1]
      : 'project';
    const hooksCheck = isCheckMode || args.includes('--dry-run');
    const hooksForce = args.includes('--force');

    try {
      const targets = parseHookTargets(rawTargets);
      const res = installHooks({
        workspaceRoot,
        targets,
        scope,
        checkOnly: hooksCheck,
        force: hooksForce
      });
      if (isJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`OKF Hook Installation (${hooksCheck ? 'Dry Run' : 'Applied'}, scope: ${scope})`);
        console.log('----------------------------------------');
        for (const r of res.results) {
          console.log(`  - [${r.target}] ${r.status}: ${r.path}`);
          if (r.warning) console.log(`    ⚠️  ${r.warning}`);
          if (r.reason) console.log(`    ℹ️  ${r.reason}`);
        }
        console.log('----------------------------------------');
      }
      process.exit(res.success ? 0 : 1);
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: err.message }));
      } else {
        console.error(`Error: ${err.message}`);
      }
      process.exit(1);
    }
  }

  if (args.includes('--verify') || args.includes('--stale-after') || args.includes('--clear-stale')) {
    const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
    const hasVerifyFlag = args.includes('--verify');
    const allStale = args.includes('--all-stale');
    const allConcepts = args.includes('--all');
    const byIdx = args.indexOf('--by') !== -1 ? args.indexOf('--by') : args.indexOf('--actor');
    const byActor = (byIdx !== -1 && args[byIdx + 1] && !args[byIdx + 1].startsWith('--'))
      ? args[byIdx + 1]
      : null;

    let staleAfterSpec = undefined;
    if (args.includes('--clear-stale')) {
      staleAfterSpec = 'none';
    } else {
      const staleIdx = args.indexOf('--stale-after');
      if (staleIdx !== -1 && args[staleIdx + 1] && !args[staleIdx + 1].startsWith('--')) {
        staleAfterSpec = args[staleIdx + 1];
      }
    }

    const valueFlags = new Set(['--bundle', '--by', '--actor', '--stale-after', '--telemetry']);
    const targets = [];
    for (let i = 0; i < args.length; i++) {
      const tok = args[i];
      if (valueFlags.has(tok)) {
        i++;
        continue;
      }
      if (tok === '--verify' || tok === '--concept') {
        if (args[i + 1] && !args[i + 1].startsWith('--')) {
          targets.push(args[i + 1]);
          i++;
        }
        continue;
      }
      if (!tok.startsWith('--')) {
        targets.push(tok);
      }
    }

    if (targets.length === 0 && !allStale && !allConcepts) {
      const msg = 'Error: Specify at least one concept path (e.g. --verify concepts/auth.md), --all-stale, or --all.';
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: msg }));
      } else {
        console.error(msg);
      }
      process.exit(1);
    }

    try {
      const verifyResult = verifyConcepts({
        bundleRoot,
        workspaceRoot,
        targets,
        allStale,
        allConcepts,
        verify: hasVerifyFlag,
        byActor,
        staleAfterSpec
      });

      let lintPassed = true;
      const siblingLintScript = path.resolve(__dirname, '..', '..', 'okf-lint', 'scripts', 'lint.js');
      const workspaceLintScript = path.join(workspaceRoot, 'okf-lint', 'scripts', 'lint.js');
      const lintScript = fs.existsSync(siblingLintScript) ? siblingLintScript : workspaceLintScript;
      if (fs.existsSync(lintScript)) {
        try {
          execFileSync(process.execPath, [lintScript, '--bundle', bundleRoot, '--drift'], {
            cwd: workspaceRoot,
            stdio: 'ignore',
            env: { ...process.env, OKF_INTERNAL_CALL: '1' }
          });
          lintPassed = true;
        } catch (e) {
          lintPassed = false;
        }
      }
      verifyResult.lintPassed = lintPassed;

      if (isJson) {
        console.log(JSON.stringify(verifyResult, null, 2));
      } else {
        console.log(`OKF Concept Verification Complete ✓`);
        console.log(`----------------------------------------`);
        if (hasVerifyFlag) {
          console.log(`Verifier Actor:        ${verifyResult.verifierActor}`);
          console.log(`Verified At:           ${verifyResult.verifiedAt}`);
        }
        console.log(`Concepts Updated:      ${verifyResult.verifiedCount}`);
        for (const r of verifyResult.results) {
          const tierPart = r.trustTier ? ` [Trust Tier: ${r.trustTier}]` : '';
          const stalePart = r.staleAfter ? ` (stale_after: ${r.staleAfter})` : '';
          console.log(`  - ${r.file}${tierPart}${stalePart}`);
        }
        console.log(`Log recorded:          ${verifyResult.logUpdated ? 'Yes' : 'No'}`);
        console.log(`Lint verification:     ${lintPassed ? 'Passed' : 'Failed'}`);
        console.log(`----------------------------------------`);
      }
      return;
    } catch (err) {
      if (isJson) {
        console.log(JSON.stringify({ success: false, error: err.message }));
      } else {
        console.error(`Error: ${err.message}`);
      }
      process.exit(1);
    }
  }

  if (args.includes('--evaluate')) {
    const telPath = resolveTelemetryPath(args) || path.join(os.homedir(), '.okf', 'telemetry.jsonl');
    if (args.includes('--reset')) {
      try {
        const dir = path.dirname(telPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(telPath, '', 'utf8');
      } catch (e) {}
      if (isJson) {
        console.log(JSON.stringify({ success: true, reset: true, telemetryPath: telPath }, null, 2));
      } else {
        console.log('✓ OKF telemetry log cleared.');
      }
      return;
    }

    const evalIdx = args.indexOf('--evaluate');
    let conversationId = null;
    if (args[evalIdx + 1] && !args[evalIdx + 1].startsWith('--')) {
      conversationId = args[evalIdx + 1];
    }
    const brainIdx = args.indexOf('--brain-dir');
    const brainDir = (brainIdx !== -1 && args[brainIdx + 1]) ? path.resolve(args[brainIdx + 1]) : undefined;
    const report = evaluateSkillsPerformance({ conversationId, brainDir, telemetryPath: telPath });
    if (isJson) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const c = report.conversation;
    const t = report.telemetry;
    console.log('==========================================================');
    console.log(`OKF Skill Self-Improvement Report${c.conversationId ? ` (Conversation: ${c.conversationId})` : ''}`);
    console.log('==========================================================');
    if (c.warning) {
      console.log(`⚠️  Warning:          ${c.warning}`);
    }
    if (c.found && c.transcriptFormat !== 'unrecognized' && c.transcriptFormat !== 'empty') {
      console.log(`Session Metrics:     ${c.stepCount} steps | ${c.userTurnCount} user turns | ${c.durationMinutes} min${c.transcriptFormat ? ` | Format: ${c.transcriptFormat}` : ''}`);
      console.log(`Gate Compliance:     ${c.gateCompliance.scorePercent}%`);
      console.log(`  - Session-start lint --drift:   ${c.gateCompliance.sessionStartLint ? 'PASS' : 'MISS'}`);
      console.log(`  - Pre-work okf-query calls:     ${c.gateCompliance.preWorkQueries > 0 ? `PASS (${c.gateCompliance.preWorkQueries} calls)` : 'MISS'}`);
      console.log(`  - OKF Check citations:          ${c.gateCompliance.conceptCitations > 0 ? `PASS (${c.gateCompliance.conceptCitations} turns)` : 'MISS'}`);
      console.log(`  - Pre-completion okf-maintain:  ${c.gateCompliance.preCompletionMaintain ? 'PASS' : 'MISS'}`);
      console.log('----------------------------------------------------------');
      console.log('Transcript Friction:');
      console.log(`  - Query misses:                 ${c.friction.queryMisses.length}${c.friction.queryMisses.length ? ` (${c.friction.queryMisses.map(m => m.missedTarget).join(', ')})` : ''}`);
      console.log(`  - Context bloat (>40KB):        ${c.friction.contextBloat.length}${c.friction.contextBloat.length ? ` (${c.friction.contextBloat.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
      console.log(`  - Backgrounded slow commands:   ${c.friction.slowCommands.length}`);
      console.log(`  - Tool errors:                  ${c.friction.toolErrors.total} (edit_file target-not-found: ${c.friction.toolErrors.editFileTargetNotFound})`);
    } else {
      console.log('Transcript:          No matching conversation transcript found.');
    }
    console.log('----------------------------------------------------------');
    console.log(`Passive Telemetry:   ${t.totalEvents} CLI events recorded`);
    console.log(`  - Query misses:                 ${t.queryMisses.length} | Fallbacks used: ${t.fallbacksUsed.length}`);
    console.log(`  - Context bloats (>40KB):       ${t.contextBloats.length} | Slow runs: ${t.slowRuns.length}`);
    console.log('----------------------------------------------------------');
    console.log('Actionable Recommendations:');
    for (let i = 0; i < report.recommendations.length; i++) {
      const r = report.recommendations[i];
      console.log(`  ${i + 1}. [${r.priority}] (${r.category}) ${r.message}`);
    }
    console.log('==========================================================');
    return;
  }

  let actor = 'process:okf-maintain';
  const actorIdx = args.indexOf('--actor');
  if (actorIdx !== -1 && args[actorIdx + 1]) {
    actor = args[actorIdx + 1];
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    const otherBranches = findBundlesOnOtherBranches(workspaceRoot);
    let err = `Error: OKF bundle not found at docs/okf or okf. Path checked: ${bundleRoot}`;
    if (otherBranches.length > 0) {
      const first = otherBranches[0];
      err += `\nHint: An OKF bundle exists on branch '${first.branch}' at '${first.bundlePath}/'. To bring it onto this branch, run: git checkout ${first.branch} -- ${first.bundlePath}`;
    }
    if (isJson) {
      console.log(JSON.stringify({ success: false, error: err, otherBranches }));
    } else {
      console.error(err);
    }
    process.exit(1);
  }

  // Auto-sync index.html and skill mirrors when running inside the okf-skills repository
  const repoSyncScript = path.join(workspaceRoot, 'scripts', 'sync-skills.js');
  if (!isCheckMode && fs.existsSync(repoSyncScript) && fs.existsSync(path.join(workspaceRoot, 'index.html'))) {
    try {
      execFileSync(process.execPath, [repoSyncScript], { cwd: workspaceRoot, stdio: 'ignore' });
    } catch (e) {}
  }

  const conceptFiles = walkConceptFiles(bundleRoot);
  const healedAssetConcepts = !isCheckMode ? healStaleHashedAssetBindings(conceptFiles, workspaceRoot, bundleRoot) : [];
  // 1. Analyze concepts for drift and documented resources
  const {
    documentedResources,
    driftedConcepts,
    staleConcepts,
    allConceptRecords,
    recordByAbsKey,
    driftedByAbsKey
  } = analyzeConceptDrift({
    conceptFiles,
    bundleRoot,
    workspaceRoot,
    healedAssetConcepts
  });

  // 2. Scan workspace for undocumented frontier files
  const frontierList = scanWorkspaceFiles(workspaceRoot, workspaceRoot, documentedResources, [], null, bundleRoot);

  // Check if index.md has unlisted frontier files or unindexed active concepts
  const indexPath = path.join(bundleRoot, 'index.md');
  const missingFrontierInIndex = [];
  if (fs.existsSync(indexPath)) {
    const bundleMarkdownLower = collectBundleMarkdownLower(bundleRoot);
    for (const f of frontierList) {
      if (!isAcknowledgedInBundle(f.path, bundleMarkdownLower)) {
        missingFrontierInIndex.push(f.path);
      }
    }
  }
  const unindexedRecords = findUnindexedConcepts(indexPath, allConceptRecords);
  const unindexedConcepts = unindexedRecords.map(r => r.file);

  // 3. Inspect steering notice files across all supported agents
  const steeringFilesToCheck = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.windsurfrules', '.clinerules', 'GEMINI.md'];
  const outdatedSteeringFiles = [];
  for (const sName of steeringFilesToCheck) {
    const sPath = path.join(workspaceRoot, sName);
    const res = inspectAndSyncSteeringFile(sPath, workspaceRoot, bundleRoot, TARGET_STEERING_VERSION, true);
    if (res.outdated) {
      outdatedSteeringFiles.push(sName);
    }
  }

  if (isCheckMode) {
    const clean =
      driftedConcepts.length === 0 &&
      missingFrontierInIndex.length === 0 &&
      unindexedConcepts.length === 0 &&
      outdatedSteeringFiles.length === 0;
    if (isJson) {
      console.log(JSON.stringify({
        success: clean,
        inSync: clean,
        bundleRoot,
        drifted: driftedConcepts,
        stale: staleConcepts,
        unindexedFrontier: missingFrontierInIndex,
        unindexedConcepts,
        outdatedSteering: outdatedSteeringFiles
      }, null, 2));
    } else {
      console.log(`OKF Maintenance Audit: ${bundleRoot}`);
      console.log(`----------------------------------------`);
      console.log(`Concepts checked:    ${conceptFiles.length}`);
      console.log(`Drifted concepts:    ${driftedConcepts.length}`);
      console.log(`Stale concepts:      ${staleConcepts.length}`);
      console.log(`Unindexed concepts:  ${unindexedConcepts.length}`);
      console.log(`Unindexed frontier:  ${missingFrontierInIndex.length}`);
      console.log(`Outdated steering:   ${outdatedSteeringFiles.length}`);
      console.log(`----------------------------------------`);
      if (driftedConcepts.length > 0) {
        console.log(`Drifted concepts:`);
        driftedConcepts.forEach(d => console.log(`  - ${d.file} (resource ${d.resource} updated on ${d.gitTime})`));
      }
      if (unindexedConcepts.length > 0) {
        console.log(`Unindexed active concepts:`);
        unindexedConcepts.forEach(c => console.log(`  - ${c}`));
      }
      if (missingFrontierInIndex.length > 0) {
        console.log(`Unindexed frontier files:`);
        missingFrontierInIndex.forEach(f => console.log(`  - ${f}`));
      }
      if (outdatedSteeringFiles.length > 0) {
        console.log(`Outdated steering files:`);
        outdatedSteeringFiles.forEach(s => console.log(`  - ${s} (outdated or missing Pre-Work / Pre-Completion Gate; run okf-maintain --sync-steering (after user approval) to sync)`));
      }
    }
    process.exit(clean ? 0 : 1);
  }

  // 3. Execution / Sync Mode
  const logEntries = [];
  const maintainParts = [];
  const updatedFiles = [];

  // 3a. Sync steering notice files only when explicitly requested via --sync-steering
  const updatedSteering = [];
  const skippedSteering = [];
  if (syncSteering) {
    for (const sName of steeringFilesToCheck) {
      const sPath = path.join(workspaceRoot, sName);
      const res = inspectAndSyncSteeringFile(sPath, workspaceRoot, bundleRoot, TARGET_STEERING_VERSION, false);
      if (res.updated) {
        updatedSteering.push(sName);
      } else if (res.skippedCustomContent) {
        skippedSteering.push({ file: sName, unexpectedHeadings: res.unexpectedHeadings || [] });
      }
    }
    if (updatedSteering.length > 0) {
      maintainParts.push(`steering \`${updatedSteering.join(', ')}\` -> v${TARGET_STEERING_VERSION}`);
    }
  }

  const syncDate = new Date();
  const nowISO = syncDate.toISOString();
  const dateStr = nowISO.slice(0, 10);

  // 3b. Update timestamps for drifted concepts — guard against silent rubber-stamping unless concept was edited or --ack-no-doc-change was passed
  const updatedConceptPaths = [];
  const skippedUneditedDrift = [];
  const allowedAbsKeys = resolveDriftGuardApprovals({
    driftedConcepts,
    driftedByAbsKey,
    recordByAbsKey,
    workspaceRoot,
    ackNoDocChange
  });

  for (const drift of driftedConcepts) {
    const absKey = path.resolve(drift.fullPath).toLowerCase();
    if (!allowedAbsKeys.has(absKey)) {
      skippedUneditedDrift.push({
        file: drift.file,
        resource: drift.resource,
        gitTime: drift.gitTime
      });
      continue;
    }

    const ok = updateConceptTimestamp(drift.fullPath, nowISO, actor, syncDate);
    if (ok) {
      updatedFiles.push(drift.file);
      updatedConceptPaths.push(drift.fullPath);
    }
  }
  for (const fullP of updatedConceptPaths) {
    try {
      fs.utimesSync(fullP, syncDate, syncDate);
    } catch (e) {}
  }
  if (updatedFiles.length > 0) {
    if (ackNoDocChange) {
      const reasonSuffix = ackReason ? `: ${ackReason}` : '';
      maintainParts.push(`timestamps (${updatedFiles.length}, --ack-no-doc-change${reasonSuffix}): ${updatedFiles.join(', ')}`);
    } else {
      maintainParts.push(`timestamps (${updatedFiles.length}): ${updatedFiles.join(', ')}`);
    }
  }

  // 3c. Auto-index unindexed active concepts and update index.md frontier
  let conceptsIndexed = false;
  let indexUpdated = false;
  let frontierDelta = { updated: false, added: 0, removed: 0, alreadyListed: 0 };
  if (fs.existsSync(indexPath)) {
    conceptsIndexed = updateIndexConcepts(indexPath, unindexedRecords);
    if (conceptsIndexed) {
      maintainParts.push(`indexed (${unindexedRecords.length}): ${unindexedConcepts.join(', ')}`);
    }
    frontierDelta = updateIndexFrontier(indexPath, frontierList, documentedResources, workspaceRoot);
    indexUpdated = Boolean(frontierDelta && frontierDelta.updated);
    if (indexUpdated) {
      maintainParts.push(
        `frontier (+${frontierDelta.added} new, -${frontierDelta.removed} removed, ${frontierDelta.alreadyListed} already listed)`
      );
    }
  }

  // 3d. Record in log.md
  if (maintainParts.length > 0) {
    logEntries.push(`\`okf-maintain\`: ${maintainParts.join('; ')}.`);
  }
  const logPath = path.join(bundleRoot, 'log.md');
  let logUpdated = false;
  if (logEntries.length > 0 && fs.existsSync(logPath)) {
    logUpdated = appendLogEntry(logPath, logEntries, dateStr);
  }

  // 3e. Regenerate visualizer only when explicitly requested via --viz
  let vizGenerated = false;
  const siblingVizScript = path.resolve(__dirname, '..', '..', 'okf-visualize', 'scripts', 'visualize.js');
  const workspaceVizScript = path.join(workspaceRoot, 'okf-visualize', 'scripts', 'visualize.js');
  const vizScript = fs.existsSync(siblingVizScript) ? siblingVizScript : workspaceVizScript;
  if (withViz && fs.existsSync(vizScript)) {
    try {
      execFileSync(process.execPath, [vizScript, '--bundle', bundleRoot, '--no-open'], {
        cwd: workspaceRoot,
        stdio: 'ignore',
        env: { ...process.env, OKF_INTERNAL_CALL: '1' }
      });
      vizGenerated = true;
    } catch (e) {}
  }

  // 3f. Verify conformance in-process via okf-lint if available (check sibling skill dir first, then workspaceRoot)
  let lintPassed = true;
  const siblingLintScript = path.resolve(__dirname, '..', '..', 'okf-lint', 'scripts', 'lint.js');
  const workspaceLintScript = path.join(workspaceRoot, 'okf-lint', 'scripts', 'lint.js');
  const lintScript = fs.existsSync(siblingLintScript) ? siblingLintScript : workspaceLintScript;
  if (fs.existsSync(lintScript)) {
    try {
      const lintMod = require(lintScript);
      if (lintMod && typeof lintMod.scanAndLint === 'function') {
        if (typeof lintMod.resetGitCaches === 'function') lintMod.resetGitCaches();
        const lintRes = lintMod.scanAndLint(bundleRoot, bundleRoot, workspaceRoot, false, false);
        lintPassed = Boolean(lintRes && Array.isArray(lintRes.errors) && lintRes.errors.length === 0);
      } else {
        execFileSync(process.execPath, [lintScript, '--bundle', bundleRoot], {
          cwd: workspaceRoot,
          stdio: 'ignore',
          env: { ...process.env, OKF_INTERNAL_CALL: '1' }
        });
        lintPassed = true;
      }
    } catch (e) {
      lintPassed = false;
    }
  }

  const nudgeLine = checkSessionAnomaliesForNudge(workspaceRoot, args);
  const durationMs = Date.now() - startTime;
  const anomalies = [];
  if (durationMs > 4000) anomalies.push('slow_exec');
  if (!lintPassed) anomalies.push('lint_error');
  if (skippedUneditedDrift.length > 0) anomalies.push('unedited_drift_blocked');

  if (isJson) {
    console.log(JSON.stringify({
      success: true,
      bundleRoot,
      updatedConcepts: updatedFiles,
      skippedUneditedDrift,
      rubberStampGuardTriggered: skippedUneditedDrift.length > 0,
      ackNoDocChange,
      indexedConcepts: conceptsIndexed ? unindexedConcepts : [],
      indexFrontierUpdated: indexUpdated,
      frontierDelta,
      steeringUpdated: updatedSteering,
      skippedSteering,
      outdatedSteering: syncSteering ? skippedSteering.map(s => s.file) : outdatedSteeringFiles,
      logUpdated,
      vizGenerated,
      lintPassed
    }, null, 2));
  } else {
    const frontierSummary = indexUpdated
      ? `Yes (+${frontierDelta.added} new, -${frontierDelta.removed} removed, ${frontierDelta.alreadyListed} already listed)`
      : 'Up to date';
    console.log(`OKF Maintenance Sync Complete 🎉`);
    console.log(`----------------------------------------`);
    console.log(`Concepts synchronized: ${updatedFiles.length}`);
    if (skippedUneditedDrift.length > 0) {
      console.log(`Concepts blocked:      ${skippedUneditedDrift.length} (unedited drift — see Drift Guard warning below)`);
    }
    console.log(`Concepts indexed:      ${conceptsIndexed ? unindexedConcepts.length : 'Up to date'}`);
    console.log(`Frontier updated:       ${frontierSummary}`);
    const steeringStatusText = updatedSteering.length > 0
      ? (skippedSteering.length > 0
        ? `${updatedSteering.join(', ')} (skipped ${skippedSteering.length} custom: ${skippedSteering.map(s => s.file).join(', ')})`
        : updatedSteering.join(', '))
      : (skippedSteering.length > 0
        ? `Skipped (${skippedSteering.length} custom headings: ${skippedSteering.map(s => s.file).join(', ')})`
        : (!syncSteering && outdatedSteeringFiles.length > 0
          ? `Skipped (${outdatedSteeringFiles.length} outdated: ${outdatedSteeringFiles.join(', ')})`
          : 'Up to date'));
    console.log(`Steering updated:       ${steeringStatusText}`);
    console.log(`Log recorded:           ${logUpdated ? 'Yes' : 'Up to date'}`);
    if (withViz) console.log(`Visualization updated:  ${vizGenerated ? 'Yes' : 'N/A'}`);
    console.log(`Lint verification:      ${lintPassed ? 'Passed' : 'Failed'}`);
    console.log(`----------------------------------------`);
    if (skippedSteering.length > 0) {
      console.log(`⚠️  Skipped steering sync to preserve custom/non-template headings:`);
      for (const s of skippedSteering) {
        console.log(`  - ${s.file}: unexpected heading(s) [${s.unexpectedHeadings.join(', ')}] — reconcile manually so custom sections are not overwritten.`);
      }
    }
    if (!syncSteering && outdatedSteeringFiles.length > 0) {
      console.log(`ℹ️  Outdated steering file(s) not modified automatically (${outdatedSteeringFiles.join(', ')}). Re-run with --sync-steering after user approval to update them.`);
    }
    if (skippedUneditedDrift.length > 0) {
      console.log(`⚠️  [OKF Drift Guard] Skipped timestamp sync for ${skippedUneditedDrift.length} drifted concept(s) whose content was not edited:`);
      for (const s of skippedUneditedDrift) {
        console.log(`  - ${s.file} (resource ${s.resource} updated on ${s.gitTime})`);
      }
      console.log(`   Update the concept's prose/frontmatter to reflect the code change, or re-run with --ack-no-doc-change [--ack-reason "<why>"] if no documentation update is needed.`);
    }
    if (nudgeLine) {
      console.log(nudgeLine);
    }
    if (fs.existsSync(logPath)) {
      try {
        const logSize = fs.statSync(logPath).size;
        if (logSize > 50 * 1024) {
          console.log(`ℹ️  log.md is ${(logSize / 1024).toFixed(1)} KB. Consider running 'node okf-maintain/scripts/maintain.js --rotate-log' to archive older entries.`);
        }
      } catch (e) {}
    }
  }

  recordTelemetry({
    skill: 'okf-maintain',
    workspaceRoot,
    mode: 'sync',
    updatedCount: updatedFiles.length,
    blockedCount: skippedUneditedDrift.length,
    frontierCount: frontierList.length,
    lintPassed,
    durationMs,
    anomalies
  }, args);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  inspectAndSyncSteeringFile,
  buildSteeringDirectivesBlock,
  resolveSkillsBase,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings,
  findUnindexedConcepts,
  updateIndexConcepts,
  getRepoCommitTimeMap,
  hasConceptSemanticEdit,
  recordTelemetry,
  evaluateSkillsPerformance,
  updateConceptVerification,
  verifyConcepts,
  loadGitignorePatterns,
  isAcknowledgedInBundle,
  isBoilerplateFrontierFile,
  rotateLogFile,
  isLogArchiveFile,
  installHooks,
  parseHookTargets
};
