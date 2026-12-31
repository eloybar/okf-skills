# OKF Codebase Modularization, Helper Consolidation & Retrieval Tuning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modularize `okf-core.js`, oversized CLI/hook/test files, eliminate duplicated cross-skill helpers, and fix lexical retrieval blind spots while preserving standalone zero-dependency skill packaging and all CI/eval invariants.

**Architecture:** Decompose `scripts/lib/okf-core.js` into 6 cohesive canonical modules under `scripts/lib/core/` with a backwards-compatible `okf-core.js` barrel re-export synced across all 6 skills by `scripts/sync-skills.js`. Extract subcommand/classifier/matcher/formatter/evaluator modules inside `okf-maintain`, `okf-learn`, and `okf-query`, split oversized lifecycle test files, and tune `search-ranker.js` with word-boundary scoring, header+BM25 rescue, and hyphenated compound matching.

**Tech Stack:** Node.js (CommonJS, built-in `node:test` & `node:assert`), pure zero-dependency JS, OKF lint/maintain/eval/sync scripts.

**Spec:** [docs/superpowers/specs/2026-12-31-okf-modularization-and-retrieval-design.md](file:///D:/projects/okf-skills/docs/superpowers/specs/2026-12-31-okf-modularization-and-retrieval-design.md)

## Global Constraints

- Zero external runtime dependencies (`node_modules` must not be required).
- Standalone skill boundary: every non-test `require()` inside `<skill>/scripts/...` must resolve strictly inside `<skill>/` (`node scripts/check-js.js`).
- Backwards-compatible public `module.exports` on `scripts/lib/okf-core.js`, `okf-lint/scripts/lib/link-parser.js`, `okf-visualize/scripts/visualize.js`, `okf-query/scripts/query.js`, `okf-maintain/scripts/maintain.js`, `okf-maintain/scripts/lib/hook-stop-gate.js`, and `okf-learn/scripts/learn.js`.
- Golden eval non-saturation: `npm run eval` must pass `--min-score 88` AND `scripts/tests/efficacy-loop.test.js` must pass `all.rawCompositeScore < 98.5`.
- Keep all tests, `okf:sync:check`, `check:js`, and `okf-lint --drift` passing with 0 errors and 0 warnings.

---

### Task 1: Split `scripts/lib/okf-core.js` into `scripts/lib/core/*.js` & Update `scripts/sync-skills.js`

**Files:**
- Create: `scripts/lib/core/frontmatter.js`
- Create: `scripts/lib/core/paths-and-bundles.js`
- Create: `scripts/lib/core/markdown.js`
- Create: `scripts/lib/core/git-drift.js`
- Create: `scripts/lib/core/frontier-rules.js`
- Create: `scripts/lib/core/telemetry.js`
- Modify: `scripts/lib/okf-core.js`
- Modify: `scripts/sync-skills.js:90-145,525-538`
- Modify: `scripts/test-parser.js:372-395`

**Interfaces:**
- Produces:
  - `scripts/lib/core/frontmatter.js`: `{ parseFrontmatter, serializeFrontmatter, getConceptBody, normalizeActor, computeTrustTier }`
  - `scripts/lib/core/paths-and-bundles.js`: `{ resolveWorkspaceAndBundle, resolveResourceLocalPath, stripTrailingSep, isLogArchiveFile, isReservedBundleFile, collectConceptResourceUris, ROOT_HYGIENE_FILES, PLANNING_OR_SCRATCH_RE, OS_TEMP_PATH_RE, isRootHygieneFile, isOkfBundleDir }`
  - `scripts/lib/core/markdown.js`: `{ stripCodeFromBody, extractLinks, resolveMarkdownLinks, extractFootnoteRefs, walkConceptFiles }`
  - `scripts/lib/core/git-drift.js`: `{ createGitDriftCore, resetGitCaches, canonicalPath, getGitTopLevel, resolveGitScope, getRepoCommitTimeMap, getRepoDirtySet, getRepoDirtyOrigEntries, getGitCommitISO, getGitLastModifiedISO, isPathDirty, isCoModifiedInLatestCommit, getEffectiveConceptTime, getResourceEffectiveModifiedISO }`
  - `scripts/lib/core/frontier-rules.js`: `{ IGNORED_FRONTIER_EXTENSIONS, IGNORED_FRONTIER_FILES, IGNORED_FRONTIER_DIRS, isBoilerplateFrontierFile, isHashedBuildAsset, compileGitignorePattern, loadGitignorePatterns, isCoveredByResource }`
  - `scripts/lib/core/telemetry.js`: `{ detectRuntimeMetadata, resolveTelemetryPath, resolveTelemetryArchivePath, recordTelemetry, debugLog, getFlagValue }`
  - `scripts/lib/okf-core.js`: re-exports every symbol above.
  - `scripts/sync-skills.js`: keeps `SHARED_CORE_MODULE_TARGETS` for `okf-core.js` and extends `syncSharedCoreModules` to sync `scripts/lib/core/*.js` into each skill's `scripts/lib/core/` (and remove stale files inside `<skill>/scripts/lib/core/`).

- [ ] **Step 1: Add failing parser test for `scripts/lib/core/` parity & shared markdown helpers**

In `scripts/test-parser.js` around line 389 (after existing `SHARED_CORE_MODULE_TARGETS` loop), add assertions checking `scripts/lib/core/*.js` parity across all 6 skill directories and verifying `okfCore.extractLinks`, `okfCore.extractFootnoteRefs`, and `okfCore.walkConceptFiles` exist and work:

```js
const canonicalCoreDir = path.resolve(__dirname, 'lib', 'core');
const coreSubfiles = fsMod.readdirSync(canonicalCoreDir).filter(f => f.endsWith('.js')).sort();
assert.ok(coreSubfiles.length >= 6, 'scripts/lib/core must contain modular core files');
for (const skill of ['okf-lint', 'okf-maintain', 'okf-query', 'okf-wayfinder', 'okf-learn', 'okf-visualize']) {
  for (const subfile of coreSubfiles) {
    const srcBuf = fsMod.readFileSync(path.join(canonicalCoreDir, subfile));
    const destPath = path.resolve(__dirname, '..', skill, 'scripts', 'lib', 'core', subfile);
    assert.ok(fsMod.existsSync(destPath), `Synced core submodule missing: ${skill}/scripts/lib/core/${subfile}`);
    assert.ok(srcBuf.equals(fsMod.readFileSync(destPath)), `Synced core submodule out of parity: ${skill}/scripts/lib/core/${subfile}`);
  }
}
assert.strictEqual(typeof okfCore.extractLinks, 'function');
assert.strictEqual(typeof okfCore.walkConceptFiles, 'function');
assert.deepStrictEqual(
  okfCore.extractLinks('See [Auth](concepts/auth.md#jwt) and `ignore [x](y.md)`'),
  [{ label: 'Auth', target: 'concepts/auth.md' }]
);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/test-parser.js`
Expected: FAIL because `scripts/lib/core` does not exist yet.

- [ ] **Step 3: Create the 6 `scripts/lib/core/*.js` modules and thin `scripts/lib/okf-core.js` barrel**

Move each cohesive section from `scripts/lib/okf-core.js` into its respective module under `scripts/lib/core/`:
1. `scripts/lib/core/telemetry.js` (`detectRuntimeMetadata`, `resolveTelemetryPath`, `resolveTelemetryArchivePath`, `debugLog`, `getFlagValue`, `recordTelemetry`). Note: in `detectRuntimeMetadata()`, adjust `pkgCandidates` and `skillCandidates` `..` depth because `telemetry.js` sits one directory deeper (`scripts/lib/core/`) than `scripts/lib/okf-core.js` (add `'..', '..', '..', '..'` / `'..', '..', '..'` candidates alongside existing ones).
2. `scripts/lib/core/frontmatter.js` (`parseFrontmatter`, `serializeFrontmatter`, `getConceptBody`, `normalizeActor`, `computeTrustTier`).
3. `scripts/lib/core/paths-and-bundles.js` (`stripTrailingSep`, `resolveResourceLocalPath`, `isLogArchiveFile`, `isReservedBundleFile`, `collectConceptResourceUris`, `ROOT_HYGIENE_FILES`, `PLANNING_OR_SCRATCH_RE`, `OS_TEMP_PATH_RE`, `isRootHygieneFile`, `isOkfBundleDir`, `resolveWorkspaceAndBundle`).
4. `scripts/lib/core/markdown.js`:
```js
'use strict';

const fs = require('fs');
const path = require('path');

function stripCodeFromBody(content) {
  return String(content || '')
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]+`/g, '');
}

function extractLinks(content, options = {}) {
  const mdOnly = options.mdOnly !== false;
  const stripped = String(content || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*\]\([^`\r\n]*`/g, '');
  const links = [];
  const linkRe = mdOnly
    ? /\[([^\]]*)\]\(([^)\s]+\.md)(?:#[A-Za-z0-9_\-]*)?\)/g
    : /\[([^\]]*)\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    links.push({
      label: match[1].replace(/`/g, '').trim(),
      target: match[2]
    });
  }
  return links;
}

function resolveMarkdownLinks(body, docDir, bundleRoot) {
  const out = [];
  const seen = new Set();
  const bundleRootResolved = path.resolve(bundleRoot);
  for (const { target } of extractLinks(body, { mdOnly: true })) {
    if (target.includes('://')) continue;
    try {
      const resolvedPath = target.startsWith('/')
        ? path.join(bundleRootResolved, target)
        : path.resolve(docDir, target);
      let rel = path.relative(bundleRootResolved, resolvedPath).split(path.sep).join('/');
      if (rel.endsWith('.md')) rel = rel.slice(0, -3);
      if (rel && !seen.has(rel)) {
        seen.add(rel);
        out.push(rel);
      }
    } catch (e) {}
  }
  return out;
}

function extractFootnoteRefs(content) {
  const stripped = stripCodeFromBody(content);
  const refs = new Set();
  const fnRe = /\[\^([A-Za-z0-9_-]+)\](?!:)/g;
  let match;
  while ((match = fnRe.exec(stripped)) !== null) {
    refs.add(match[1]);
  }
  return Array.from(refs);
}

function walkConceptFiles(dir, bundleRoot, list = []) {
  if (!fs.existsSync(dir)) return list;
  for (const file of fs.readdirSync(dir)) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      walkConceptFiles(fullPath, bundleRoot, list);
    } else if (stat.isFile() && file.endsWith('.md')) {
      const lower = file.toLowerCase();
      if (lower === 'index.md' || lower === 'log.md') continue;
      list.push(fullPath);
    }
  }
  return list;
}

module.exports = {
  stripCodeFromBody,
  extractLinks,
  resolveMarkdownLinks,
  extractFootnoteRefs,
  walkConceptFiles
};
```
5. `scripts/lib/core/git-drift.js` (imports `parseFrontmatter` from `./frontmatter.js` and `isReservedBundleFile` from `./paths-and-bundles.js`).
6. `scripts/lib/core/frontier-rules.js` (frontier extensions/files/dirs, `isBoilerplateFrontierFile`, `isHashedBuildAsset`, `compileGitignorePattern`, `loadGitignorePatterns`, `isCoveredByResource`).
7. Update `scripts/lib/okf-core.js` to spread-export all 6 `./core/*.js` modules.

- [ ] **Step 4: Update `scripts/sync-skills.js` to sync `scripts/lib/core/*.js` and run sync**

In `scripts/sync-skills.js`, extend `syncSharedCoreModules` to mirror `scripts/lib/core/*.js` into each skill's `scripts/lib/core/` directory (removing any stale `.js` file in `<skill>/scripts/lib/core/` not present in `scripts/lib/core/`). Then run:

Run: `node scripts/sync-skills.js`
Expected: `✓ OKF Skill Sync Complete (...)`

- [ ] **Step 5: Run tests & static checks**

Run: `node scripts/check-js.js; node scripts/test-parser.js; node scripts/test-lifecycle.js`
Expected: All checks and tests PASS.

- [ ] **Step 6: Commit**

```bash
git add scripts/lib/core scripts/lib/okf-core.js scripts/sync-skills.js scripts/test-parser.js okf-*/scripts/lib index.html README.md
git commit -m "refactor(core): modularize okf-core into scripts/lib/core and sync across skills"
```

---

### Task 2: Deduplicate Cross-Skill Markdown & Path Helpers (`okf-lint`, `okf-visualize`, `okf-maintain/prune`, `okf-query`)

**Files:**
- Modify: `okf-lint/scripts/lib/link-parser.js`
- Modify: `okf-visualize/scripts/visualize.js`
- Modify: `okf-maintain/scripts/prune.js:1-60`
- Modify: `okf-query/scripts/query.js:1-160,860-881`
- Modify: `okf-query/scripts/lib/search-ranker.js:1-30`

**Interfaces:**
- Consumes: `./okf-core.js` (`stripCodeFromBody`, `extractLinks`, `resolveMarkdownLinks`, `extractFootnoteRefs`, `walkConceptFiles`, `isLogArchiveFile`, `isReservedBundleFile`, `getConceptBody`, `collectConceptResourceUris`, `ROOT_HYGIENE_FILES`, `isRootHygieneFile`).
- Produces: Backwards-compatible exports on `link-parser.js`, `visualize.js` (`extractLinks(body, docDir, bundleRoot)` delegating to `resolveMarkdownLinks`), and `query.js` (`scanConcepts(dir, bundleRoot, workspaceRoot)` delegating to `walkConceptFiles`).

- [ ] **Step 1: Verify existing tests cover link parsing, visualize, prune, and query before editing**

Run: `node scripts/test-parser.js`
Expected: PASS (baseline confirmed).

- [ ] **Step 2: Deduplicate helpers across `link-parser.js`, `visualize.js`, `prune.js`, `query.js`, and `search-ranker.js`**

1. In `okf-lint/scripts/lib/link-parser.js`, replace duplicate implementations with imports/re-exports from `./okf-core.js`:
```js
const {
  stripCodeFromBody,
  extractLinks,
  extractFootnoteRefs,
  isLogArchiveFile,
  isReservedBundleFile
} = require('./okf-core.js');

module.exports = {
  stripCodeFromBody,
  extractLinks,
  extractFootnoteRefs,
  isLogArchiveFile,
  isReservedBundleFile
};
```
2. In `okf-visualize/scripts/visualize.js`, import `resolveMarkdownLinks` and `walkConceptFiles` from `./lib/okf-core.js`; replace custom `walkConcepts` body with `walkConceptFiles(bundleRoot, bundleRoot)` and replace custom `extractLinks(body, docDir, bundleRoot)` body with `return resolveMarkdownLinks(body, docDir, bundleRoot);`.
3. In `okf-maintain/scripts/prune.js`, import `extractLinks` from `./lib/okf-core.js` and replace local `extractLinks(markdown)` calls with `extractLinks(markdown, { mdOnly: false })`.
4. In `okf-query/scripts/query.js`, remove local duplicates of `getConceptBody`, `collectConceptResourceUris`, `ROOT_HYGIENE_FILES`, `PLANNING_OR_SCRATCH_RE`, `OS_TEMP_PATH_RE`, `isRootHygieneFile`; import them from `./lib/okf-core.js` and rewrite `scanConcepts` to iterate `walkConceptFiles(dir, bundleRoot)` so `eval-okf.js` and tests keep working identically.
5. In `okf-query/scripts/lib/search-ranker.js`, replace `defaultCollectConceptResourceUris` with `const { collectConceptResourceUris: defaultCollectConceptResourceUris } = require('./okf-core.js');`.

- [ ] **Step 3: Run `sync-skills.js` and full verification**

Run: `node scripts/sync-skills.js; node scripts/check-js.js; node scripts/test-parser.js; node scripts/test-lifecycle.js`
Expected: PASS (0 errors across all skill boundaries, `index.html` synced).

- [ ] **Step 4: Commit**

```bash
git add okf-lint/scripts/lib/link-parser.js okf-visualize/scripts/visualize.js okf-maintain/scripts/prune.js okf-query/scripts/query.js okf-query/scripts/lib/search-ranker.js index.html
git commit -m "refactor(skills): deduplicate markdown, link, and path helpers via okf-core"
```

---

### Task 3: Decompose `okf-maintain/scripts/lib/hook-stop-gate.js`

**Files:**
- Create: `okf-maintain/scripts/lib/hook-shell-classifier.js`
- Create: `okf-maintain/scripts/lib/hook-transcript-inspector.js`
- Modify: `okf-maintain/scripts/lib/hook-stop-gate.js`
- Test: `scripts/tests/lifecycle-hardening.test.js`

**Interfaces:**
- Consumes: Node built-ins (`fs`, `os`, `path`, `child_process`).
- Produces:
  - `hook-shell-classifier.js`: `{ splitShellSegments, hasCommandSubstitution, extractHeredocDelimsFromSegment, isVcsSegmentWithoutSubstitution, isHarmlessVcsOrNavSegment, scanQuoteState, hasTrailingContinuation, parseShellLinesWithHeredocs, isPureVcsOrOkfShellCommand, hasUnquotedWriteRedirect, stripShellControlPrefixes, extractBacktickSubstitutions, hasUnquotedBacktick, extractCommandSubstitutions, isPureLocalReadonlyInspectionCommand, extractFirstShellToken, stripLeadingCommandWrappers, extractInlineSubshellScript, segmentHasOpsInvocation, commandMatchesOpsRegex, commandHasRemoteOrOpsInvocation, commandHasReadonlyOpsInvocation, commandMutatesOkfBundle, isSimpleOkfShellCommand }`
  - `hook-transcript-inspector.js`: `{ extractUserText, isRealUserTurn, inspectCurrentTurnForUnmaintainedOps }`
  - `hook-stop-gate.js`: retains `{ findClosestOkfBundle, isSteeringNoticeWarning, filterActionableWarnings, resolveSkillScript, evaluateStopGate, runStopGateCli }` and re-exports all classifier/inspector helpers.

- [ ] **Step 1: Verify Stop Gate baseline tests pass**

Run: `node --test scripts/tests/lifecycle-hardening.test.js`
Expected: PASS.

- [ ] **Step 2: Extract `hook-shell-classifier.js` and `hook-transcript-inspector.js`**

Move lines 10–679 (shell regexes + segment/heredoc/ops/read-only/OKF-write classifiers) into `okf-maintain/scripts/lib/hook-shell-classifier.js` and lines 681–806 (transcript parsing + `inspectCurrentTurnForUnmaintainedOps`, importing classifier predicates from `./hook-shell-classifier.js`) into `okf-maintain/scripts/lib/hook-transcript-inspector.js`. Update `okf-maintain/scripts/lib/hook-stop-gate.js` to import and re-export them alongside `evaluateStopGate` and `runStopGateCli`.

- [ ] **Step 3: Run static checks and Stop Gate tests**

Run: `node scripts/check-js.js; node --test scripts/tests/lifecycle-hardening.test.js scripts/tests/lifecycle-drift-stopgate.test.js`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add okf-maintain/scripts/lib/hook-shell-classifier.js okf-maintain/scripts/lib/hook-transcript-inspector.js okf-maintain/scripts/lib/hook-stop-gate.js
git commit -m "refactor(hooks): split shell classifier and transcript inspector from hook-stop-gate"
```

---

### Task 4: Decompose `okf-maintain/scripts/maintain.js`

**Files:**
- Create: `okf-maintain/scripts/lib/maintain-subcommands.js`
- Create: `okf-maintain/scripts/lib/maintain-sync.js`
- Modify: `okf-maintain/scripts/maintain.js`

**Interfaces:**
- Consumes: `./lib/okf-core.js`, `./lib/telemetry-nudge.js`, `./lib/git-drift.js`, `./lib/frontier.js`, `./lib/verify.js`, `./lib/drift-analyzer.js`, `./lib/log-rotation.js`, `./lib/steering.js`, `./lib/hooks-installer.js`, `./lib/bootstrap.js`.
- Produces:
  - `maintain-subcommands.js`: `{ runRotateLogCommand, runBootstrapCommand, runInstallHooksCommand, runVerifyCommand, runEvaluateCommand }`
  - `maintain-sync.js`: `{ runMaintainSync }`
  - `maintain.js`: preserves all existing `module.exports` and delegates subcommands + main sync loop cleanly.

- [ ] **Step 1: Extract `maintain-subcommands.js` and `maintain-sync.js`**

Move the `--rotate-log`, `--bootstrap`, `--install-hooks`, `--verify`/`--stale-after`/`--clear-stale`, and `--evaluate` blocks (`maintain.js` lines 237–590) into `okf-maintain/scripts/lib/maintain-subcommands.js`, and move the main sync pipeline (`maintain.js` lines 592–935) into `okf-maintain/scripts/lib/maintain-sync.js`. Keep `maintain.js` as a ~220-line router + `resolveWorkspaceAndBundle` + `findBundlesOnOtherBranches` + `printHelp` + `module.exports`.

- [ ] **Step 2: Run full test & sync checks**

Run: `node scripts/sync-skills.js; node scripts/check-js.js; node scripts/test-parser.js; node scripts/test-lifecycle.js`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add okf-maintain/scripts/lib/maintain-subcommands.js okf-maintain/scripts/lib/maintain-sync.js okf-maintain/scripts/maintain.js
git commit -m "refactor(maintain): extract subcommands and sync pipeline from maintain.js"
```

---

### Task 5: Decompose `okf-learn/scripts/learn.js` and `okf-query/scripts/query.js`

**Files:**
- Create: `okf-learn/scripts/lib/performance-evaluator.js`
- Create: `okf-learn/scripts/lib/learn-cli-modes.js`
- Modify: `okf-learn/scripts/learn.js`
- Create: `okf-query/scripts/lib/file-matcher.js`
- Create: `okf-query/scripts/lib/output-budgeter.js`
- Modify: `okf-query/scripts/query.js`

**Interfaces:**
- Consumes: `./lib/okf-core.js`, existing `okf-learn/scripts/lib/*` and `okf-query/scripts/lib/*`.
- Produces:
  - `okf-learn/scripts/lib/performance-evaluator.js`: `{ resolveSkillLearningsPath, resolveLearnStatePath, readResetTimestampMs, recordSkillLearning, isOkfSkillsWorkspace, archiveFileBeforeClear, evaluateSkillsPerformance }`
  - `okf-learn/scripts/lib/learn-cli-modes.js`: `{ runCorpusModes, printAuditReport }`
  - `okf-query/scripts/lib/file-matcher.js`: `{ matchFileTargets }`
  - `okf-query/scripts/lib/output-budgeter.js`: `{ sliceToUtf8Bytes, buildBoundedToc, formatConceptBody, formatQueryContextBlock }`
  - `learn.js` and `query.js` preserve all existing `module.exports`.

- [ ] **Step 1: Extract `okf-learn` submodules**

Move lines 17–68 and 137–468 from `okf-learn/scripts/learn.js` into `okf-learn/scripts/lib/performance-evaluator.js`, and move the `--index-corpus`/`--corpus`/`--mine-eval`/`--judge-queue` + audit output formatting blocks (lines 624–892) into `okf-learn/scripts/lib/learn-cli-modes.js`. Update `learn.js` to delegate and re-export all symbols.

- [ ] **Step 2: Extract `okf-query` submodules**

Move `--file` multi-tier matching (`matchSingleFile` and path normalization/external check helpers) into `okf-query/scripts/lib/file-matcher.js`, and move UTF-8 budgeting/TOC/excerpting/formatting (`sliceToUtf8Bytes`, `buildBoundedToc`, `formatConceptBody`, `buildConceptHeaderLines`, `buildCompactNoticeLine`, `estimateCompactEntryBytes`, and context block printing) into `okf-query/scripts/lib/output-budgeter.js`. Update `query.js` to delegate and preserve `module.exports` + `scanConcepts`.

- [ ] **Step 3: Run `sync-skills.js` (to update `index.html` `s5q-panel-2` for `query.js`) and full tests**

Run: `node scripts/sync-skills.js; node scripts/check-js.js; node scripts/test-parser.js; node scripts/test-lifecycle.js; node scripts/eval-okf.js --min-score 88`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add okf-learn/scripts/lib/performance-evaluator.js okf-learn/scripts/lib/learn-cli-modes.js okf-learn/scripts/learn.js okf-query/scripts/lib/file-matcher.js okf-query/scripts/lib/output-budgeter.js okf-query/scripts/query.js index.html
git commit -m "refactor(learn,query): extract evaluator, CLI modes, file matcher, and output budgeter"
```

---

### Task 6: Split Oversized Lifecycle Test Suites (`scripts/tests/`)

**Files:**
- Delete: `scripts/tests/lifecycle-hardening.test.js`
- Create: `scripts/tests/hardening-hooks.test.js`
- Create: `scripts/tests/hardening-platform.test.js`
- Delete: `scripts/tests/lifecycle-query-learn.test.js`
- Create: `scripts/tests/lifecycle-query.test.js`
- Create: `scripts/tests/lifecycle-learn-audit.test.js`

**Interfaces:**
- Consumes: `scripts/tests/helpers.js` (`runScript`, `initGitRepo`, etc.).
- Produces: Focused `*.test.js` suites auto-discovered by `scripts/test-lifecycle.js`.

- [ ] **Step 1: Split `lifecycle-hardening.test.js` (`1,685` lines)**

Move Stop Gate, SessionStart, and hook template tests (lines 470–1202 and 1357–1632) into `scripts/tests/hardening-hooks.test.js`, and move `check-js`, `--rotate-log`, `install.ps1`, `install.sh`, `--install-hooks`, `--bootstrap`, and `okf-visualize` XSS/CSP tests into `scripts/tests/hardening-platform.test.js`. Delete `lifecycle-hardening.test.js`.

- [ ] **Step 2: Split `lifecycle-query-learn.test.js` (`1,408` lines)**

Split Step 21 (query ranking, budgeting, `--log`, telemetry) into `scripts/tests/lifecycle-query.test.js` and Steps 22–23 (telemetry nudge, `okf-learn` session audit, qualitative signals, `--bind` auto-remediation) into `scripts/tests/lifecycle-learn-audit.test.js`, giving each suite its own isolated temp workspace setup/teardown. Delete `lifecycle-query-learn.test.js`.

- [ ] **Step 3: Run all lifecycle and static checks**

Run: `node scripts/check-js.js; node scripts/test-lifecycle.js`
Expected: Every test suite passes with 0 failures and 0 skipped tests.

- [ ] **Step 4: Commit**

```bash
git add scripts/tests/
git commit -m "test(lifecycle): split hardening and query-learn suites into focused domain files"
```

---

### Task 7: Principled Retrieval Improvements in `okf-query/scripts/lib/search-ranker.js`

**Files:**
- Modify: `okf-query/scripts/lib/search-ranker.js`
- Modify: `scripts/test-parser.js` (add unit tests for word-boundary matching, body-bleed vs header/BM25 rescue, and hyphenated bigram matching)

**Interfaces:**
- Consumes: `collectConceptResourceUris` from `./okf-core.js` (or injected).
- Produces: Improved `rankSearchMatches` preserving signature `(allConcepts, rawSearchString, collectConceptResourceUris)`.

- [ ] **Step 1: Write failing unit tests in `scripts/test-parser.js` for the 3 general retrieval behaviors**

Add targeted unit assertions on `queryMod.rankSearchMatches` in `scripts/test-parser.js`:

```js
const rankingFixtures = [
  {
    relativePath: 'concepts/api-gateway.md',
    frontmatter: {
      title: 'API Gateway',
      description: 'Edge HTTP routing and per-route rate limiting.',
      tags: ['gateway', 'api', 'rate-limit']
    },
    body: 'Terminates external HTTP traffic and enforces rate limits.'
  },
  {
    relativePath: 'concepts/observability.md',
    frontmatter: {
      title: 'Observability Telemetry',
      description: 'Tracing, logging, and PII redaction rules.',
      tags: ['telemetry', 'logging']
    },
    body: 'Redacts x-api-key headers. Tracks outbound RPC calls, span events, delivery rates, verification failures, and memory queue capacity across services. Prevent burst spikes.'
  },
  {
    relativePath: 'concepts/notify.md',
    frontmatter: {
      title: 'Notification Dispatcher',
      description: 'Outbound webhook delivery queues with retry backoff.',
      tags: ['notifications', 'webhook', 'queue']
    },
    body: 'Outbound delivery queues process failed webhooks with exponential backoff.'
  },
  {
    relativePath: 'concepts/deploy.md',
    frontmatter: {
      title: 'Deploy Playbook',
      description: 'Release automation, blue-green rollout steps, and rollback.',
      tags: ['deployment', 'release']
    },
    body: 'Runs CI checks and rollbacks.'
  }
];

const apiHits = queryMod.rankSearchMatches(rankingFixtures, 'preventing api abuse burst traffic');
assert.strictEqual(apiHits[0].concept.relativePath, 'concepts/api-gateway.md', 'Word-boundary match on api must outrank x-api-key substring bleed');

const notifyHits = queryMod.rankSearchMatches(rankingFixtures, 'outbound event delivery failure queue');
assert.strictEqual(notifyHits[0].concept.relativePath, 'concepts/notify.md', 'Header-matched subsystem doc must outrank scattered body-only matches');

const deployHits = queryMod.rankSearchMatches(rankingFixtures, 'blue green traffic drain abort');
assert.ok(deployHits.length > 0 && deployHits[0].concept.relativePath === 'concepts/deploy.md', 'Hyphenated compound bigram blue-green in description must rescue blue green query');
```

- [ ] **Step 2: Run parser tests to verify new assertions fail**

Run: `node scripts/test-parser.js`
Expected: FAIL on the newly added ranking assertions.

- [ ] **Step 3: Implement the 3 general ranking improvements in `okf-query/scripts/lib/search-ranker.js`**

1. Add `hasWordBoundaryMatch(blob, term)` using escaped RegExp `(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])` for short/alphabetic tokens (`!/[./\\:-]/.test(tok)`), falling back to `.includes()` for path/route/compound tokens containing `/`, `.`, `-`, `_`, `:`.
2. Include `desc` in `identityHeaderBlob` (or add a dedicated `rescueHeaderBlob` covering `title`, `aliases`, `tags`, `relPath`, `sourcesText`, `desc`) and add adjacent hyphenated query bigram checks (`${g1.tok}-${g2.tok}`) in fallback rescue when primary/stemmed matches are empty.
3. In `exactAndFullMatches` vs `partialMatches`, tag items with `headerTokenHits`; when `exactAndFullMatches.length > 0` consists *only* of non-exact-phrase items with `headerTokenHits === 0` (pure body scatter), merge high-scoring header-matched `partialMatches` (`headerTokenHits >= 2`) and rank by `weightedScore` (which incorporates `bm25 * 8 + headerStemHits * 5 + headerTokenHits * 5`).

- [ ] **Step 4: Run parser tests, lifecycle tests, and `eval-okf.js` (checking non-saturation `< 98.5`)**

Run: `node scripts/test-parser.js; node scripts/test-lifecycle.js; node scripts/eval-okf.js --min-score 88`
Expected:
- `test-parser.js` PASS
- `test-lifecycle.js` PASS (including `efficacy-loop.test.js` `all.rawCompositeScore < 98.5`)
- `eval-okf.js` shows improved `Retrieval` & `Reg` across splits (`> 93.13`).

- [ ] **Step 5: Commit**

```bash
git add okf-query/scripts/lib/search-ranker.js scripts/test-parser.js
git commit -m "feat(query): use word-boundary token matching, header-aware ranking, and hyphenated compound rescue"
```

---

### Task 8: Final Sync, OKF Bundle Upkeep, Full Verification & PR Merge

**Files:**
- Modify: `docs/okf/concepts/knowledge-loop.md`
- Modify: `docs/okf/concepts/okf-maintain-skill.md`
- Modify: `docs/okf/concepts/okf-query-skill.md`
- Modify: `docs/okf/concepts/okf-lint-skill.md`
- Modify: `docs/okf/concepts/okf-learn-skill.md`
- Modify: `docs/okf/concepts/okf-visualize-skill.md`
- Modify: `docs/okf/concepts/skill-catalog-sync.md`
- Modify: `docs/okf/log.md`
- Modify: `index.html`, `README.md` (if `sync-skills.js` updates any panels)

**Interfaces:**
- Consumes: Final code state on `feat/modularize-core-and-retrieval`.
- Produces: Synchronized repo, clean `okf-lint --drift` (0 errors, 0 warnings), merged PR on `main`.

- [ ] **Step 1: Update OKF concept `sources:` bindings & prose + `docs/okf/log.md`**

Update `sources:` and relevant architecture notes in `docs/okf/concepts/` for the new `scripts/lib/core/` directory and new skill `scripts/lib/` submodules, and add a dated entry (`## 2026-12-31`) to `docs/okf/log.md`.

- [ ] **Step 2: Run full sync, maintain, lint, tests, and eval**

Run:
```powershell
node scripts/sync-skills.js; node okf-maintain/scripts/maintain.js; node okf-lint/scripts/lint.js --drift; npm test; npm run okf:sync:check; node scripts/eval-okf.js --min-score 88
```
Expected: All commands exit 0 with 0 errors and 0 warnings.

- [ ] **Step 3: Commit upkeep & push branch**

```bash
git add -A
git commit -m "docs(okf): sync bundle concepts and log for core modularization"
git push -u origin HEAD
```

- [ ] **Step 4: Open PR, verify CI, rebase-merge, and sync local `main`**

```bash
gh pr create --title "refactor: modularize core/entrypoints, consolidate helpers, and tune retrieval" --body "Implements the modularization, helper consolidation, and retrieval tuning design."
gh pr merge --rebase --delete-branch
git checkout main
git pull --ff-only
```
