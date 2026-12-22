const fs = require('fs');
const os = require('os');
const path = require('path');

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

function resolveSkillLearningsPath(args = []) {
  const idx = args.indexOf('--learnings');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_SKILL_LEARNINGS_PATH) return path.resolve(process.env.OKF_SKILL_LEARNINGS_PATH);
  return path.join(os.homedir(), '.okf', 'skill-learnings.jsonl');
}

function resolveLearnStatePath(args = [], telPathOverride = null) {
  const idx = args.indexOf('--state');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_LEARN_STATE_PATH) return path.resolve(process.env.OKF_LEARN_STATE_PATH);
  const telIdx = args.indexOf('--telemetry');
  if (telIdx !== -1 && args[telIdx + 1]) {
    return path.join(path.dirname(path.resolve(args[telIdx + 1])), 'learn-state.json');
  }
  if (process.env.OKF_TELEMETRY_PATH) {
    return path.join(path.dirname(path.resolve(process.env.OKF_TELEMETRY_PATH)), 'learn-state.json');
  }
  if (telPathOverride) {
    return path.join(path.dirname(path.resolve(telPathOverride)), 'learn-state.json');
  }
  return path.join(os.homedir(), '.okf', 'learn-state.json');
}

function readResetTimestampMs(statePath) {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (data && data.resetAt) {
      const ms = new Date(data.resetAt).getTime();
      return isNaN(ms) ? null : ms;
    }
  } catch (e) {}
  return null;
}

function recordSkillLearning({ workspaceRoot, skill, category, message }, args = []) {
  const learningsPath = resolveSkillLearningsPath(args);
  const dir = path.dirname(learningsPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = {
    timestamp: new Date().toISOString(),
    workspaceRoot: workspaceRoot || process.cwd(),
    skill: skill || 'okf-skills',
    category: category || 'general',
    message
  };
  fs.appendFileSync(learningsPath, JSON.stringify(payload) + '\n', 'utf8');
  return { success: true, note: payload, learningsPath };
}

function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  if (bundleIdx !== -1 && args[bundleIdx + 1]) {
    const bundleRoot = path.resolve(cwd, args[bundleIdx + 1]);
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

const { isPureOkfShellCommand } = require('./lib/shell-classifier.js');
const { createBundleRemediation } = require('./lib/bundle-remediation.js');
const { createTranscriptAnalyzer } = require('./lib/transcript-analyzer.js');
const {
  resolveWarehouseDir,
  indexCorpus,
  computeCohortReport,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore,
  assignDatasetSplits
} = require('./lib/corpus-warehouse.js');
const {
  loadJudgments,
  recordJudgment,
  buildStratifiedJudgeQueue,
  runExternalJudge
} = require('./lib/judge-pipeline.js');
const {
  loadConvergenceState,
  loadExperiments,
  evaluateConvergenceStatus
} = require('./lib/convergence-engine.js');
const {
  sanitizeTextForPublicEval,
  mineEvalCandidates
} = require('./lib/eval-miner.js');

const {
  inferWorkspaceFromPath,
  walkBundleConcepts,
  bundleConceptsCache,
  getCachedBundleConcepts,
  ROOT_HYGIENE_FILES,
  isRootHygieneQueryTarget,
  isQueryMissResolvedInBundle,
  bindSourceToConcept
} = createBundleRemediation({ parseFrontmatter });

const {
  fileUriToPath,
  measureOkfContextBlockBytes,
  isSyntheticUserTurn,
  sanitizeUserTurnText,
  isUserCorrectionTurn,
  extractSearchQueryFromCommand,
  collectWorkspaceConceptHints,
  preInferWorkspaceFromRecords,
  matchesWorkspaceFilter,
  hasConceptCitation,
  isOkfBundleReadPath,
  countCommandPreWorkQueries,
  detectTranscriptFormat,
  extractClaudeToolResultText,
  getRecordTimestampMs,
  filterRawLinesAfterReset,
  analyzeSingleTranscript,
  isMetaLearnTranscript,
  summarizeCandidateLines,
  scanTranscriptDirectory,
  discoverTranscriptCandidates
} = createTranscriptAnalyzer({ inferWorkspaceFromPath, getCachedBundleConcepts, isRootHygieneQueryTarget, isQueryMissResolvedInBundle });

function isOkfSkillsWorkspace(dir) {
  if (!dir) return false;
  return (
    fs.existsSync(path.join(dir, 'okf-maintain', 'scripts', 'maintain.js')) &&
    fs.existsSync(path.join(dir, 'okf-query', 'scripts', 'query.js'))
  );
}

function archiveFileBeforeClear(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.trim()) return null;
    const ext = path.extname(filePath);
    const base = filePath.slice(0, filePath.length - ext.length);
    const backupPath = `${base}.prev${ext}`;
    fs.writeFileSync(backupPath, content, 'utf8');
    return backupPath;
  } catch (e) {
    return null;
  }
}

function evaluateSkillsPerformance(options = {}) {
  const brainDir = options.brainDir || process.env.OKF_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  const telemetryPath = options.telemetryPath;
  const skillLearningsPath = options.skillLearningsPath || resolveSkillLearningsPath();
  const statePath = options.statePath || resolveLearnStatePath([], telemetryPath);
  const resetAtMs = options.resetAtMs !== undefined ? options.resetAtMs : readResetTimestampMs(statePath);
  const workspaceRoot = options.workspaceRoot || process.cwd();
  const bundleRoot = options.bundleRoot || (fs.existsSync(path.join(workspaceRoot, 'docs', 'okf')) ? path.join(workspaceRoot, 'docs', 'okf') : path.join(workspaceRoot, 'okf'));
  const excludeConvId = options.excludeConversationId || process.env.OKF_CURRENT_CONVERSATION_ID || null;
  let targetConvId = options.conversationId || null;

  const effectiveWorkspaceFilter = options.allWorkspaces
    ? null
    : (options.workspaceFilter || (!targetConvId && !options.brainDir && !isOkfSkillsWorkspace(workspaceRoot) ? workspaceRoot : null));

  const candidates = discoverTranscriptCandidates({
    brainDir: options.brainDir || process.env.OKF_BRAIN_DIR || null,
    excludeConversationId: excludeConvId,
    resetAtMs,
    workspaceFilter: effectiveWorkspaceFilter
  });

  if (!targetConvId && candidates.length > 0) {
    // Smart --latest: prefer the most recent substantive session (completed reply and not a pure /okf-learn meta-session)
    // so running /okf-learn automatically evaluates the prior real coding session.
    const substantive = candidates.find(c => c.isSubstantive);
    targetConvId = (substantive || candidates[0]).id;
  }

  const telemetry = {
    totalEvents: 0,
    bySkill: {},
    queryMisses: [],
    fallbacksUsed: [],
    contextBloats: [],
    slowRuns: [],
    driftGuardBlocks: []
  };

  if (telemetryPath && fs.existsSync(telemetryPath)) {
    try {
      const rawTel = fs.readFileSync(telemetryPath, 'utf8').trim();
      if (rawTel) {
        for (const line of rawTel.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (effectiveWorkspaceFilter && !matchesWorkspaceFilter(ev.workspaceRoot, effectiveWorkspaceFilter)) {
            continue;
          }
          telemetry.totalEvents++;
          telemetry.bySkill[ev.skill] = (telemetry.bySkill[ev.skill] || 0) + 1;
          const anoms = Array.isArray(ev.anomalies) ? ev.anomalies : [];
          if (anoms.includes('query_miss')) {
            if (!isQueryMissResolvedInBundle(ev.mode || 'file', ev.query, ev.workspaceRoot)) {
              telemetry.queryMisses.push({ timestamp: ev.timestamp, mode: ev.mode || 'file', query: ev.query, workspaceRoot: ev.workspaceRoot });
            }
          }
          if (anoms.includes('fallback_used')) {
            telemetry.fallbacksUsed.push({ timestamp: ev.timestamp, query: ev.query, matchTiers: ev.matchTiers, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('context_bloat')) {
            telemetry.contextBloats.push({ timestamp: ev.timestamp, query: ev.query, outputBytes: ev.outputBytes, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('slow_exec')) {
            telemetry.slowRuns.push({ timestamp: ev.timestamp, skill: ev.skill, durationMs: ev.durationMs, workspaceRoot: ev.workspaceRoot });
          }
          if (anoms.includes('unedited_drift_blocked')) {
            telemetry.driftGuardBlocks.push({
              timestamp: ev.timestamp,
              workspaceRoot: ev.workspaceRoot,
              updatedCount: ev.updatedCount,
              ...(typeof ev.blockedCount === 'number' ? { blockedCount: ev.blockedCount } : {})
            });
          }
        }
      }
    } catch (e) {}
  }

  const skillLearningsQueue = [];
  if (skillLearningsPath && fs.existsSync(skillLearningsPath)) {
    try {
      const rawNotes = fs.readFileSync(skillLearningsPath, 'utf8').trim();
      if (rawNotes) {
        for (const line of rawNotes.split(/\r?\n/)) {
          if (!line.trim()) continue;
          skillLearningsQueue.push(JSON.parse(line));
        }
      }
    } catch (e) {}
  }

  const learningSignals = {
    userCorrections: [],
    oversizedConcepts: []
  };

  if (fs.existsSync(bundleRoot)) {
    const concepts = walkBundleConcepts(bundleRoot, bundleRoot);
    for (const c of concepts) {
      if (c.bodyLength > 12000) {
        learningSignals.oversizedConcepts.push({
          file: c.file,
          title: c.frontmatter.title || c.file,
          bodyChars: c.bodyLength
        });
      }
    }
  }

  let targetTranscriptPath = null;
  if (targetConvId) {
    if (targetConvId.endsWith('.jsonl') && fs.existsSync(targetConvId)) {
      targetTranscriptPath = path.resolve(targetConvId);
      targetConvId = path.basename(targetConvId, '.jsonl');
    } else {
      const matchedCandidate = candidates.find(c => c.id === targetConvId);
      if (matchedCandidate) {
        targetTranscriptPath = matchedCandidate.tPath;
      } else {
        const agyFallback = path.join(brainDir, targetConvId, '.system_generated', 'logs', 'transcript.jsonl');
        const flatFallback = path.join(brainDir, `${targetConvId}.jsonl`);
        targetTranscriptPath = fs.existsSync(flatFallback) ? flatFallback : agyFallback;
      }
    }
  }
  const { conversation, userCorrections } = analyzeSingleTranscript(targetTranscriptPath, targetConvId, { resetAtMs });
  learningSignals.userCorrections = userCorrections;

  const recentSessions = [];
  if (options.recentLimit && options.recentLimit > 0 && candidates.length > 0) {
    const substantiveCandidates = candidates.filter(c => c.isSubstantive);
    const pool = substantiveCandidates.length > 0 ? substantiveCandidates : candidates;
    for (const cand of pool.slice(0, options.recentLimit)) {
      const { conversation: cSummary } = analyzeSingleTranscript(cand.tPath, cand.id, { resetAtMs });
      recentSessions.push({
        conversationId: cand.id,
        transcriptFormat: cSummary.transcriptFormat,
        inferredWorkspace: cSummary.inferredWorkspace,
        stepCount: cSummary.stepCount,
        userTurnCount: cSummary.userTurnCount,
        scorePercent: cSummary.gateCompliance.scorePercent,
        queryMisses: cSummary.friction.queryMisses.length,
        contextBloat: cSummary.friction.contextBloat.length,
        truncatedQueries: cSummary.friction.truncatedQueries.length,
        toolErrors: cSummary.friction.toolErrors.total
      });
    }
  }

  const recommendations = [];
  if (skillLearningsQueue.length > 0) {
    recommendations.push({
      priority: 'HIGH',
      category: 'skill-backlog',
      message: `${skillLearningsQueue.length} queued skill-level learning note(s) in ~/.okf/skill-learnings.jsonl (${skillLearningsQueue.map(n => `[${n.skill}] ${n.message}`).slice(0, 3).join('; ')}). Apply inside okf-skills and clear with "node okf-learn/scripts/learn.js --clear-notes".`
    });
  }
  if (conversation.friction.queryMisses.length > 0 || telemetry.queryMisses.length > 0) {
    const currentWsNorm = path.resolve(workspaceRoot).replace(/\\/g, '/').toLowerCase();
    const allMisses = [
      ...conversation.friction.queryMisses.map(m => ({
        mode: m.mode || (m.missedTarget === '(search query)' ? 'search' : 'file'),
        target: m.missedTarget,
        workspaceRoot: conversation.inferredWorkspace || null
      })),
      ...telemetry.queryMisses.map(m => ({
        mode: m.mode || 'file',
        target: m.query,
        workspaceRoot: m.workspaceRoot || null
      }))
    ].filter(m => m.target);
    const fileMissMap = new Map();
    for (const m of allMisses) {
      if (m.mode === 'search') continue;
      const normTarget = m.target.replace(/\\/g, '/');
      const wsNorm = m.workspaceRoot ? path.resolve(m.workspaceRoot).replace(/\\/g, '/') : null;
      const isExternal = wsNorm && wsNorm.toLowerCase() !== currentWsNorm;
      const dedupKey = `${normTarget.toLowerCase()}|${isExternal ? wsNorm.toLowerCase() : ''}`;
      if (!fileMissMap.has(dedupKey)) {
        fileMissMap.set(dedupKey, { target: normTarget, workspaceRoot: isExternal ? wsNorm : null });
      }
    }
    const fileMissEntries = Array.from(fileMissMap.values()).slice(0, 5);
    const searchMissMap = new Map();
    for (const m of allMisses) {
      if (m.mode !== 'search') continue;
      const wsNorm = m.workspaceRoot ? path.resolve(m.workspaceRoot).replace(/\\/g, '/') : null;
      const isExternal = wsNorm && wsNorm.toLowerCase() !== currentWsNorm;
      const dedupKey = `${m.target.toLowerCase()}|${isExternal ? wsNorm.toLowerCase() : ''}`;
      if (!searchMissMap.has(dedupKey)) {
        searchMissMap.set(dedupKey, { target: m.target, workspaceRoot: isExternal ? wsNorm : null });
      }
    }
    const searchMissEntries = Array.from(searchMissMap.values()).slice(0, 5);
    if (fileMissEntries.length > 0) {
      const hasExternal = fileMissEntries.some(e => e.workspaceRoot);
      const formattedTargets = fileMissEntries
        .map(e => (e.workspaceRoot ? `${e.target} [in ${e.workspaceRoot}]` : e.target))
        .join(', ');
      const bindHint = hasExternal
        ? 'node okf-learn/scripts/learn.js --bind <file> --concept <concept> --bundle <workspace>/docs/okf'
        : 'node okf-learn/scripts/learn.js --bind <file> --concept <concept>';
      recommendations.push({
        priority: 'HIGH',
        category: 'concept-coverage',
        message: `Bind missed files in docs/okf/ concepts using "${bindHint}" for queried paths (${formattedTargets}).`
      });
    }
    if (searchMissEntries.length > 0) {
      const formattedSearchTargets = searchMissEntries
        .map(e => (e.workspaceRoot ? `${e.target} [in ${e.workspaceRoot}]` : e.target))
        .join(', ');
      recommendations.push({
        priority: 'MED',
        category: 'search-coverage',
        message: `Add missing search keywords/tags to relevant concepts (or author a new concept) for missed search queries (${formattedSearchTargets}).`
      });
    }
  }
  if (
    conversation.friction.contextBloat.length > 0 ||
    telemetry.contextBloats.length > 0 ||
    learningSignals.oversizedConcepts.length > 0
  ) {
    recommendations.push({
      priority: 'HIGH',
      category: 'context-budget',
      message: 'Large query output or oversized concept (>12KB) detected. Split oversized concepts or narrow resource/sources bindings.'
    });
  } else if (conversation.friction.truncatedQueries.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'context-truncation',
      message: `Detected ${conversation.friction.truncatedQueries.length} okf-query output(s) truncated by the CLI tool output ceiling (>9.5KB). Upgrade okf-query or narrow resource/sources bindings (or pass --budget <bytes>).`
    });
  }
  if (learningSignals.userCorrections.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'lesson-extraction',
      message: `Detected ${learningSignals.userCorrections.length} corrective user turn(s). Review learningSignals.userCorrections and codify durable constraints in the relevant OKF concept.`
    });
  }
  if (conversation.friction.slowCommands.length > 0 || telemetry.slowRuns.length > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'performance',
      message: 'OKF CLI command exceeded wait threshold or backgrounded. Ensure git commit batching is active or increase WaitMsBeforeAsync.'
    });
  }
  if (telemetry.driftGuardBlocks.length >= 3) {
    recommendations.push({
      priority: 'MED',
      category: 'drift-guard',
      message: `OKF Drift Guard blocked unedited concept syncs ${telemetry.driftGuardBlocks.length} time(s) in telemetry. Update affected concept prose before running okf-maintain, or pass --ack-no-doc-change when code changes do not affect documented contracts.`
    });
  }
  if (conversation.friction.toolErrors.editFileTargetNotFound > 0) {
    recommendations.push({
      priority: 'MED',
      category: 'editing-ergonomics',
      message: `Detected ${conversation.friction.toolErrors.editFileTargetNotFound} edit_file target-not-found error(s). On Windows CRLF files, use single-line Target strings or read exact line ranges before editing.`
    });
  }
  if (conversation.found && conversation.gateCompliance.scorePercent < 100) {
    recommendations.push({
      priority: 'HIGH',
      category: 'gate-compliance',
      message: `OKF Steering Gate compliance was ${conversation.gateCompliance.scorePercent}%. Ensure pre-edit lint --drift, pre-work query, concept citations, and pre-completion maintain run when modifying code.`
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      priority: 'LOW',
      category: 'healthy',
      message: 'All OKF gates passed with zero query misses, context bloat, or slow commands.'
    });
  }

  return {
    success: true,
    conversation,
    recentSessions,
    telemetry,
    skillLearningsQueue,
    learningSignals,
    recommendations
  };
}

function printHelp() {
  console.log(`
OKF Learn (v0.2) — Session Transcript & Telemetry Self-Improvement Engine
Usage: node okf-learn/scripts/learn.js [<conversation-id> | --latest] [options]

Modes:
  --latest (or no args)            Evaluate the most recent post-reset coding session + ~/.okf/telemetry.jsonl.
  <conversation-id>                Evaluate a specific conversation transcript ID or .jsonl path.
  --recent [N]                     Summarize the last N (default 5) substantive post-reset sessions.
  --bind <file> --concept <md>     Add <file> to <md>'s sources: frontmatter and refresh generated.at.
  --note "<msg>" [--skill <name>]  Append a cross-repo skill improvement item to ~/.okf/skill-learnings.jsonl.
  --clear-notes                    Clear queued notes in ~/.okf/skill-learnings.jsonl.
  --reset                          Clear telemetry, skill notes, and advance the ~/.okf/learn-state.json watermark.
  --corpus                         Incrementally index all conversations and emit cohort efficacy & cluster report.
  --index-corpus [--quiet]         Incrementally update ~/.okf/warehouse/corpus-index.json only.
  --judge-queue [--limit N]        Emit stratified LLM-as-a-Judge evidence packets (or run --judge-cmd "<cmd>").
  --record-judgment <json|file>    Validate and append a judgment record into ~/.okf/warehouse/judgments.jsonl.
  --mine-eval [--out <path>]       Export sanitized eval candidates to ~/.okf/warehouse/mined-eval-candidates.json.

Options:
  --bundle <path>                  Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --workspace <path>               Filter --latest / --recent and telemetry to a specific workspace path.
  --all-workspaces                 Discover transcripts across all workspaces (default outside okf-skills is current workspace).
  --warehouse <dir>                Custom warehouse directory (default: ~/.okf/warehouse).
  --force-reindex                  Re-analyze all transcripts instead of using cached mtime entries.
  --brain-dir <path>               Custom transcript root directory.
  --exclude <conversation-id>      Exclude a specific conversation ID from --latest / --recent discovery.
  --json                           Emit structured JSON report.
  -h, --help                       Show this help message and exit.
`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const isJson = args.includes('--json');
  const telPath = resolveTelemetryPath(args) || path.join(os.homedir(), '.okf', 'telemetry.jsonl');
  const learningsPath = resolveSkillLearningsPath(args);
  const statePath = resolveLearnStatePath(args, telPath);

  if (args.includes('--clear-notes')) {
    try {
      const dir = path.dirname(learningsPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(learningsPath, '', 'utf8');
    } catch (e) {}
    if (isJson) {
      console.log(JSON.stringify({ success: true, clearedNotes: true, learningsPath }, null, 2));
    } else {
      console.log('✓ OKF skill learnings queue cleared.');
    }
    return;
  }

  if (args.includes('--reset')) {
    const resetAt = new Date().toISOString();
    let archivedTelemetryPath = null;
    let archivedLearningsPath = null;
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      archivedTelemetryPath = archiveFileBeforeClear(telPath);
      fs.writeFileSync(telPath, '', 'utf8');
      if (fs.existsSync(learningsPath)) {
        archivedLearningsPath = archiveFileBeforeClear(learningsPath);
        fs.writeFileSync(learningsPath, '', 'utf8');
      }
      const stateDir = path.dirname(statePath);
      if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify({ resetAt }, null, 2) + '\n', 'utf8');
    } catch (e) {}
    if (isJson) {
      console.log(JSON.stringify({
        success: true,
        reset: true,
        resetAt,
        telemetryPath: telPath,
        learningsPath,
        archivedTelemetryPath,
        archivedLearningsPath,
        statePath
      }, null, 2));
    } else {
      const backupMsg = archivedTelemetryPath || archivedLearningsPath
        ? ' (archived prior logs to .prev.jsonl)'
        : '';
      console.log(`✓ OKF telemetry log, skill learnings queue, and session history watermark cleared${backupMsg}.`);
    }
    return;
  }

  const noteIdx = args.indexOf('--note');
  if (noteIdx !== -1 && args[noteIdx + 1]) {
    const { workspaceRoot } = resolveWorkspaceAndBundle(args);
    const skillIdx = args.indexOf('--skill');
    const catIdx = args.indexOf('--category');
    const res = recordSkillLearning(
      {
        workspaceRoot,
        skill: skillIdx !== -1 && args[skillIdx + 1] ? args[skillIdx + 1] : 'okf-skills',
        category: catIdx !== -1 && args[catIdx + 1] ? args[catIdx + 1] : 'general',
        message: args[noteIdx + 1]
      },
      args
    );
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`✓ Queued skill learning note for [${res.note.skill}] in ${res.learningsPath}`);
    }
    return;
  }

  const bindIdx = args.indexOf('--bind');
  const conceptIdx = args.indexOf('--concept');
  if (bindIdx !== -1 && args[bindIdx + 1] && conceptIdx !== -1 && args[conceptIdx + 1]) {
    const warehouseDir = resolveWarehouseDir(args);
  const getOptVal = (flag) => {
    const idx = args.indexOf(flag);
    return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
  };

  if (args.includes('--record-judgment')) {
    const rawArg = getOptVal('--record-judgment');
    if (!rawArg) {
      console.error('Missing JSON string or file path for --record-judgment.');
      process.exit(1);
    }
    const payloadText = fs.existsSync(rawArg) ? fs.readFileSync(rawArg, 'utf8') : rawArg;
    const saved = recordJudgment(warehouseDir, JSON.parse(payloadText));
    if (isJson) console.log(JSON.stringify({ success: true, judgment: saved }, null, 2));
    else console.log(`✓ Recorded judgment for ${saved.conversationId}: ${saved.okfAttribution} / ${saved.rootCauseBucket}`);
    return;
  }

  if (args.includes('--index-corpus') || args.includes('--corpus') || args.includes('--judge-queue') || args.includes('--mine-eval')) {
    const quiet = args.includes('--quiet');
    const brainArg = getOptVal('--brain-dir');
    const wsArg = getOptVal('--workspace');
    const corpusRes = indexCorpus({
      warehouseDir,
      brainDir: brainArg ? path.resolve(brainArg) : undefined,
      telemetryPath: telPath,
      workspaceFilter: wsArg ? path.resolve(wsArg) : undefined,
      allWorkspaces: args.includes('--all-workspaces') || !wsArg,
      forceReindex: args.includes('--force-reindex'),
      analyzeSingleTranscript,
      discoverTranscriptCandidates
    });

    if (args.includes('--index-corpus')) {
      if (!quiet) {
        if (isJson) {
          console.log(JSON.stringify({
            success: true,
            warehouseDir: corpusRes.warehouseDir,
            indexPath: corpusRes.indexPath,
            indexedCount: corpusRes.indexedCount,
            cachedCount: corpusRes.cachedCount,
            totalEntries: corpusRes.totalEntries
          }, null, 2));
        } else {
          console.log(`✓ Corpus indexed: ${corpusRes.totalEntries} conversations (+${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached) -> ${corpusRes.indexPath}`);
        }
      }
      return;
    }

    if (args.includes('--mine-eval')) {
      assignDatasetSplits(corpusRes.entries);
      const outPath = getOptVal('--out')
        ? path.resolve(getOptVal('--out'))
        : path.join(warehouseDir, 'mined-eval-candidates.json');
      const mined = mineEvalCandidates({ entries: corpusRes.entries, outPath });
      if (isJson) console.log(JSON.stringify({ success: true, outPath, mined }, null, 2));
      else console.log(`✓ Mined ${mined.retrievalCandidates.length} retrieval and ${mined.correctionCandidates.length} correction candidates -> ${outPath}`);
      return;
    }

    const judgments = loadJudgments(warehouseDir);
    if (args.includes('--judge-queue')) {
      const limitVal = parseInt(getOptVal('--limit') || '10', 10) || 10;
      const queue = buildStratifiedJudgeQueue({ entries: corpusRes.entries, judgments, limit: limitVal });
      const judgeCmd = getOptVal('--judge-cmd');
      if (judgeCmd) {
        const execRes = runExternalJudge({ packets: queue.packets, judgeCmd, warehouseDir });
        if (isJson) console.log(JSON.stringify({ success: execRes.errors.length === 0, queue, ...execRes }, null, 2));
        else console.log(`✓ External judge completed: ${execRes.recorded.length} recorded, ${execRes.errors.length} error(s).`);
        return;
      }
      if (isJson) console.log(JSON.stringify({ success: true, ...queue }, null, 2));
      else {
        console.log(`Stratified Judge Queue: ${queue.packets.length} packet(s) (${queue.totalUnjudged} unjudged substantive sessions)`);
        for (const p of queue.packets) {
          console.log(`  - [${p.stratum}] ${p.conversationId} | score=${p.efficacyScore} | usedOkf=${p.efficacy.usedOkf} | misses=${p.friction.queryMisses.length}`);
        }
      }
      return;
    }

    // --corpus full cohort efficacy report
    const cohortReport = computeCohortReport(corpusRes.entries, corpusRes.telemetryArchiveEvents, judgments);
    const convergence = evaluateConvergenceStatus({
      state: loadConvergenceState(warehouseDir),
      corpusReport: cohortReport,
      evalReport: null,
      experiments: loadExperiments(warehouseDir)
    });
    if (isJson) {
      console.log(JSON.stringify({
        success: true,
        warehouseDir: corpusRes.warehouseDir,
        indexedCount: corpusRes.indexedCount,
        cachedCount: corpusRes.cachedCount,
        cohortReport,
        convergence: {
          mode: convergence.mode,
          reason: convergence.reason,
          patienceCount: convergence.patienceCount,
          maxPatience: convergence.maxPatience
        }
      }, null, 2));
      return;
    }
    const uvn = cohortReport.cohorts.okfUsedVsNotUsed;
    const wOkf = cohortReport.cohorts.withinOkfWorkspaces;
    console.log('==========================================================');
    console.log('OKF System-Wide Corpus Efficacy Report');
    console.log('==========================================================');
    console.log(`Corpus:          ${cohortReport.totals.totalConversations} conversations (${cohortReport.totals.substantiveConversations} substantive | +${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached)`);
    console.log(`Workspaces:      ${cohortReport.totals.workspaceCount} total (${cohortReport.totals.okfEnabledWorkspaces} OKF-enabled) | Telemetry archive: ${cohortReport.totals.telemetryArchiveEvents} events`);
    console.log(`Splits:          train=${cohortReport.totals.splits.train} | val=${cohortReport.totals.splits.val} | holdout=${cohortReport.totals.splits.holdout}`);
    console.log(`Convergence:     ${convergence.mode.toUpperCase()} (patience ${convergence.patienceCount}/${convergence.maxPatience})`);
    console.log('----------------------------------------------------------');
    console.log(`OKF Used vs Not: used=${uvn.groupA.efficacyScore.mean} (n=${uvn.groupA.count}) | notUsed=${uvn.groupB.efficacyScore.mean} (n=${uvn.groupB.count}) | delta=${uvn.efficacyScoreDelta}`);
    console.log(`In OKF Repos:    grounded=${wOkf.groupA.efficacyScore.mean} (n=${wOkf.groupA.count}) | skipped=${wOkf.groupB.efficacyScore.mean} (n=${wOkf.groupB.count}) | delta=${wOkf.efficacyScoreDelta}`);
    if (cohortReport.conceptUtility.length > 0) {
      console.log(`Concept Utility: ${cohortReport.conceptUtility.length} tracked (oversized: ${cohortReport.conceptUtility.filter(c => c.flag === 'oversized').length}, low-utility: ${cohortReport.conceptUtility.filter(c => c.flag === 'low-utility').length})`);
    }
    if (cohortReport.failureClusters.length > 0) {
      console.log('Top Failure Clusters:');
      for (const fc of cohortReport.failureClusters.slice(0, 5)) {
        console.log(`  - [${fc.track}] ${fc.id}: freq=${fc.frequency}, impact=${fc.impactScore} — ${fc.label}`);
      }
    }
    console.log('==========================================================');
    return;
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
    const res = bindSourceToConcept({
      workspaceRoot,
      bundleRoot,
      filePath: args[bindIdx + 1],
      conceptRelPath: args[conceptIdx + 1]
    });
    if (isJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.bound) {
      console.log(`✓ Bound '${res.file}' into concept '${res.concept}'.`);
    } else {
      console.log(`ℹ '${res.file}' is already bound in '${res.concept}'.`);
    }
    return;
  }

  const warehouseDir = resolveWarehouseDir(args);
  const getOptVal = (flag) => {
    const idx = args.indexOf(flag);
    return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
  };

  if (args.includes('--record-judgment')) {
    const rawArg = getOptVal('--record-judgment');
    if (!rawArg) {
      console.error('Missing JSON string or file path for --record-judgment.');
      process.exit(1);
    }
    const payloadText = fs.existsSync(rawArg) ? fs.readFileSync(rawArg, 'utf8') : rawArg;
    const saved = recordJudgment(warehouseDir, JSON.parse(payloadText));
    if (isJson) console.log(JSON.stringify({ success: true, judgment: saved }, null, 2));
    else console.log(`✓ Recorded judgment for ${saved.conversationId}: ${saved.okfAttribution} / ${saved.rootCauseBucket}`);
    return;
  }

  if (args.includes('--index-corpus') || args.includes('--corpus') || args.includes('--judge-queue') || args.includes('--mine-eval')) {
    const quiet = args.includes('--quiet');
    const brainArg = getOptVal('--brain-dir');
    const wsArg = getOptVal('--workspace');
    const corpusRes = indexCorpus({
      warehouseDir,
      brainDir: brainArg ? path.resolve(brainArg) : undefined,
      telemetryPath: telPath,
      workspaceFilter: wsArg ? path.resolve(wsArg) : undefined,
      allWorkspaces: args.includes('--all-workspaces') || !wsArg,
      forceReindex: args.includes('--force-reindex'),
      analyzeSingleTranscript,
      discoverTranscriptCandidates
    });

    if (args.includes('--index-corpus')) {
      if (!quiet) {
        if (isJson) {
          console.log(JSON.stringify({
            success: true,
            warehouseDir: corpusRes.warehouseDir,
            indexPath: corpusRes.indexPath,
            indexedCount: corpusRes.indexedCount,
            cachedCount: corpusRes.cachedCount,
            totalEntries: corpusRes.totalEntries
          }, null, 2));
        } else {
          console.log(`✓ Corpus indexed: ${corpusRes.totalEntries} conversations (+${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached) -> ${corpusRes.indexPath}`);
        }
      }
      return;
    }

    if (args.includes('--mine-eval')) {
      assignDatasetSplits(corpusRes.entries);
      const outPath = getOptVal('--out')
        ? path.resolve(getOptVal('--out'))
        : path.join(warehouseDir, 'mined-eval-candidates.json');
      const mined = mineEvalCandidates({ entries: corpusRes.entries, outPath });
      if (isJson) console.log(JSON.stringify({ success: true, outPath, mined }, null, 2));
      else console.log(`✓ Mined ${mined.retrievalCandidates.length} retrieval and ${mined.correctionCandidates.length} correction candidates -> ${outPath}`);
      return;
    }

    const judgments = loadJudgments(warehouseDir);
    if (args.includes('--judge-queue')) {
      const limitVal = parseInt(getOptVal('--limit') || '10', 10) || 10;
      const queue = buildStratifiedJudgeQueue({ entries: corpusRes.entries, judgments, limit: limitVal });
      const judgeCmd = getOptVal('--judge-cmd');
      if (judgeCmd) {
        const execRes = runExternalJudge({ packets: queue.packets, judgeCmd, warehouseDir });
        if (isJson) console.log(JSON.stringify({ success: execRes.errors.length === 0, queue, ...execRes }, null, 2));
        else console.log(`✓ External judge completed: ${execRes.recorded.length} recorded, ${execRes.errors.length} error(s).`);
        return;
      }
      if (isJson) console.log(JSON.stringify({ success: true, ...queue }, null, 2));
      else {
        console.log(`Stratified Judge Queue: ${queue.packets.length} packet(s) (${queue.totalUnjudged} unjudged substantive sessions)`);
        for (const p of queue.packets) {
          console.log(`  - [${p.stratum}] ${p.conversationId} | score=${p.efficacyScore} | usedOkf=${p.efficacy.usedOkf} | misses=${p.friction.queryMisses.length}`);
        }
      }
      return;
    }

    // --corpus full cohort efficacy report
    const cohortReport = computeCohortReport(corpusRes.entries, corpusRes.telemetryArchiveEvents, judgments);
    const convergence = evaluateConvergenceStatus({
      state: loadConvergenceState(warehouseDir),
      corpusReport: cohortReport,
      evalReport: null,
      experiments: loadExperiments(warehouseDir)
    });
    if (isJson) {
      console.log(JSON.stringify({
        success: true,
        warehouseDir: corpusRes.warehouseDir,
        indexedCount: corpusRes.indexedCount,
        cachedCount: corpusRes.cachedCount,
        cohortReport,
        convergence: {
          mode: convergence.mode,
          reason: convergence.reason,
          patienceCount: convergence.patienceCount,
          maxPatience: convergence.maxPatience
        }
      }, null, 2));
      return;
    }
    const uvn = cohortReport.cohorts.okfUsedVsNotUsed;
    const wOkf = cohortReport.cohorts.withinOkfWorkspaces;
    console.log('==========================================================');
    console.log('OKF System-Wide Corpus Efficacy Report');
    console.log('==========================================================');
    console.log(`Corpus:          ${cohortReport.totals.totalConversations} conversations (${cohortReport.totals.substantiveConversations} substantive | +${corpusRes.indexedCount} new, ${corpusRes.cachedCount} cached)`);
    console.log(`Workspaces:      ${cohortReport.totals.workspaceCount} total (${cohortReport.totals.okfEnabledWorkspaces} OKF-enabled) | Telemetry archive: ${cohortReport.totals.telemetryArchiveEvents} events`);
    console.log(`Splits:          train=${cohortReport.totals.splits.train} | val=${cohortReport.totals.splits.val} | holdout=${cohortReport.totals.splits.holdout}`);
    console.log(`Convergence:     ${convergence.mode.toUpperCase()} (patience ${convergence.patienceCount}/${convergence.maxPatience})`);
    console.log('----------------------------------------------------------');
    console.log(`OKF Used vs Not: used=${uvn.groupA.efficacyScore.mean} (n=${uvn.groupA.count}) | notUsed=${uvn.groupB.efficacyScore.mean} (n=${uvn.groupB.count}) | delta=${uvn.efficacyScoreDelta}`);
    console.log(`In OKF Repos:    grounded=${wOkf.groupA.efficacyScore.mean} (n=${wOkf.groupA.count}) | skipped=${wOkf.groupB.efficacyScore.mean} (n=${wOkf.groupB.count}) | delta=${wOkf.efficacyScoreDelta}`);
    if (cohortReport.conceptUtility.length > 0) {
      console.log(`Concept Utility: ${cohortReport.conceptUtility.length} tracked (oversized: ${cohortReport.conceptUtility.filter(c => c.flag === 'oversized').length}, low-utility: ${cohortReport.conceptUtility.filter(c => c.flag === 'low-utility').length})`);
    }
    if (cohortReport.failureClusters.length > 0) {
      console.log('Top Failure Clusters:');
      for (const fc of cohortReport.failureClusters.slice(0, 5)) {
        console.log(`  - [${fc.track}] ${fc.id}: freq=${fc.frequency}, impact=${fc.impactScore} — ${fc.label}`);
      }
    }
    console.log('==========================================================');
    return;
  }

  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);
  let conversationId = null;
  const convFlagIdx = args.indexOf('--conversation');
  const evalFlagIdx = args.indexOf('--evaluate');
  const excludeIdx = args.indexOf('--exclude');
  const excludeConversationId = (excludeIdx !== -1 && args[excludeIdx + 1]) ? args[excludeIdx + 1] : undefined;

  let recentLimit = 0;
  const recentIdx = args.indexOf('--recent');
  if (recentIdx !== -1) {
    const nextArg = args[recentIdx + 1];
    if (nextArg && !nextArg.startsWith('--') && /^\d+$/.test(nextArg)) {
      recentLimit = parseInt(nextArg, 10);
    } else {
      recentLimit = 5;
    }
  }

  if (convFlagIdx !== -1 && args[convFlagIdx + 1] && !args[convFlagIdx + 1].startsWith('--')) {
    conversationId = args[convFlagIdx + 1];
  } else if (evalFlagIdx !== -1 && args[evalFlagIdx + 1] && !args[evalFlagIdx + 1].startsWith('--')) {
    conversationId = args[evalFlagIdx + 1];
  } else {
    const flagsWithVal = new Set([
      '--brain-dir',
      '--bundle',
      '--telemetry',
      '--learnings',
      '--state',
      '--conversation',
      '--evaluate',
      '--bind',
      '--concept',
      '--note',
      '--skill',
      '--category',
      '--exclude',
      '--workspace',
      '--warehouse',
      '--limit',
      '--judge-cmd',
      '--record-judgment',
      '--out'
    ]);
    for (let i = 0; i < args.length; i++) {
      if (flagsWithVal.has(args[i])) {
        i++;
        continue;
      }
      if (args[i] === '--recent') {
        if (args[i + 1] && /^\d+$/.test(args[i + 1])) i++;
        continue;
      }
      if (!args[i].startsWith('--')) {
        conversationId = args[i];
        break;
      }
    }
  }

  const brainIdx = args.indexOf('--brain-dir');
  const brainDir = (brainIdx !== -1 && args[brainIdx + 1]) ? path.resolve(args[brainIdx + 1]) : undefined;
  const allWorkspaces = args.includes('--all-workspaces');
  const wsFlagIdx = args.indexOf('--workspace');
  const explicitWorkspaceFilter = (wsFlagIdx !== -1 && args[wsFlagIdx + 1] && !args[wsFlagIdx + 1].startsWith('--'))
    ? path.resolve(args[wsFlagIdx + 1])
    : undefined;
  const report = evaluateSkillsPerformance({
    conversationId,
    excludeConversationId,
    recentLimit,
    brainDir,
    allWorkspaces,
    workspaceFilter: explicitWorkspaceFilter,
    telemetryPath: telPath,
    skillLearningsPath: learningsPath,
    statePath,
    workspaceRoot,
    bundleRoot
  });

  if (isJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const c = report.conversation;
  const t = report.telemetry;
  const ls = report.learningSignals;
  console.log('==========================================================');
  console.log(`OKF Skill Self-Improvement Report${c.conversationId ? ` (Conversation: ${c.conversationId})` : ''}`);
  console.log('==========================================================');
  if (c.warning) {
    console.log(`⚠️  Warning:          ${c.warning}`);
  }
  if (c.found && c.transcriptFormat !== 'unrecognized' && c.transcriptFormat !== 'empty') {
    console.log(`Session Metrics:     ${c.stepCount} steps | ${c.userTurnCount} user turns | ${c.durationMinutes} min${c.transcriptFormat ? ` | Format: ${c.transcriptFormat}` : ''}${c.inferredWorkspace ? ` | Workspace: ${c.inferredWorkspace}` : ''}`);
    console.log(`Gate Compliance:     ${c.gateCompliance.scorePercent}%`);
    console.log(`  - Session-start lint --drift:   ${c.gateCompliance.sessionStartLint ? 'PASS' : 'MISS'}`);
    console.log(`  - Pre-work okf-query calls:     ${c.gateCompliance.preWorkQueries > 0 ? `PASS (${c.gateCompliance.preWorkQueries} calls)` : 'MISS'}`);
    console.log(`  - OKF Check citations:          ${c.gateCompliance.conceptCitations > 0 ? `PASS (${c.gateCompliance.conceptCitations} turns)` : 'MISS'}`);
    console.log(`  - Pre-completion okf-maintain:  ${c.gateCompliance.preCompletionMaintain ? 'PASS' : 'MISS'}`);
    console.log('----------------------------------------------------------');
    console.log('Transcript Friction:');
    console.log(`  - Query misses:                 ${c.friction.queryMisses.length}${c.friction.queryMisses.length ? ` (${c.friction.queryMisses.map(m => m.missedTarget).join(', ')})` : ''}`);
    console.log(`  - Context bloat (>40KB):        ${c.friction.contextBloat.length}${c.friction.contextBloat.length ? ` (${c.friction.contextBloat.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
    console.log(`  - Truncated queries (>9.5KB):   ${c.friction.truncatedQueries.length}${c.friction.truncatedQueries.length ? ` (${c.friction.truncatedQueries.map(b => `step ${b.step}: ${Math.round(b.bytes / 1024)}KB`).join(', ')})` : ''}`);
    console.log(`  - Backgrounded slow commands:   ${c.friction.slowCommands.length}`);
    console.log(`  - Tool errors:                  ${c.friction.toolErrors.total} (edit_file target-not-found: ${c.friction.toolErrors.editFileTargetNotFound})`);
    console.log('----------------------------------------------------------');
    console.log('Qualitative Learning Signals:');
    console.log(`  - User corrections detected:    ${ls.userCorrections.length}`);
    console.log(`  - Oversized concepts (>12KB):   ${ls.oversizedConcepts.length}${ls.oversizedConcepts.length ? ` (${ls.oversizedConcepts.map(o => o.file).join(', ')})` : ''}`);
  } else {
    console.log('Transcript:          No matching conversation transcript found.');
  }
  if (report.recentSessions && report.recentSessions.length > 0) {
    console.log('----------------------------------------------------------');
    console.log(`Recent Substantive Sessions (${report.recentSessions.length}):`);
    for (const rs of report.recentSessions) {
      console.log(`  - ${rs.conversationId} | ${rs.stepCount} steps | gates: ${rs.scorePercent}% | misses: ${rs.queryMisses} | bloat: ${rs.contextBloat} | errors: ${rs.toolErrors}${rs.inferredWorkspace ? ` | ${rs.inferredWorkspace}` : ''}`);
    }
  }
  if (report.skillLearningsQueue && report.skillLearningsQueue.length > 0) {
    console.log('----------------------------------------------------------');
    console.log(`Queued Cross-Repo Skill Learnings (${report.skillLearningsQueue.length}):`);
    for (const qn of report.skillLearningsQueue) {
      console.log(`  - [${qn.skill}/${qn.category}] ${qn.message} (from ${qn.workspaceRoot})`);
    }
  }
  console.log('----------------------------------------------------------');
  console.log(`Passive Telemetry:   ${t.totalEvents} CLI events recorded`);
  console.log(`  - Query misses:                 ${t.queryMisses.length} | Fallbacks used: ${t.fallbacksUsed.length}`);
  console.log(`  - Context bloats (>40KB):       ${t.contextBloats.length} | Slow runs: ${t.slowRuns.length} | Drift guard blocks: ${t.driftGuardBlocks.length}`);
  console.log('----------------------------------------------------------');
  console.log('Actionable Recommendations:');
  for (let i = 0; i < report.recommendations.length; i++) {
    const r = report.recommendations[i];
    console.log(`  ${i + 1}. [${r.priority}] (${r.category}) ${r.message}`);
  }
  console.log('==========================================================');
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  evaluateSkillsPerformance,
  analyzeSingleTranscript,
  discoverTranscriptCandidates,
  isUserCorrectionTurn,
  hasConceptCitation,
  collectWorkspaceConceptHints,
  isRootHygieneQueryTarget,
  isPureOkfShellCommand,
  measureOkfContextBlockBytes,
  bindSourceToConcept,
  recordTelemetry,
  recordSkillLearning,
  resolveSkillLearningsPath,
  resolveWarehouseDir,
  indexCorpus,
  computeCohortReport,
  bootstrapMeanCI,
  mannWhitneyU,
  computeSessionEfficacyScore,
  assignDatasetSplits,
  loadJudgments,
  recordJudgment,
  buildStratifiedJudgeQueue,
  sanitizeTextForPublicEval,
  mineEvalCandidates
};
