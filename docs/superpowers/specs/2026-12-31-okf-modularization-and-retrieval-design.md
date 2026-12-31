# OKF Codebase Modularization, Helper Consolidation & Retrieval Tuning Design

**Date:** 2026-12-31  
**Branch:** `feat/modularize-core-and-retrieval`  
**Status:** Proposed for Review

---

## 1. Purpose & Constraints

Bring the `okf-skills` codebase from a 4.5/5 baseline to 5/5 by resolving structural monoliths, cross-skill helper duplication, and lexical retrieval blind spots while strictly preserving the repository's core architectural invariants:

1. **Zero external runtime dependencies:** All 7 skills (`okf`, `okf-wayfinder`, `okf-query`, `okf-lint`, `okf-maintain`, `okf-visualize`, `okf-learn`) run on pure Node.js CommonJS without `node_modules`.
2. **Standalone skill packaging:** Every `<skill>/scripts/` module must resolve all relative `require()` calls inside its own `<skill>/` directory, enforced by `scripts/check-js.js`. Cross-skill sharing continues via `scripts/sync-skills.js`.
3. **Backwards-compatible public exports:** Existing entrypoints and `require('./lib/okf-core.js')` consumers (CLI scripts, evals, and tests) keep working through thin facades/re-exports.
4. **Eval non-saturation & complexity discipline:** `scripts/eval-okf.js` must improve genuine retrieval quality without overfitting and must preserve `all.rawCompositeScore < 98.5` in `scripts/tests/efficacy-loop.test.js`.

---

## 2. Shared Core Modularization & Cross-Skill Helper Consolidation

### 2.1 Split `scripts/lib/okf-core.js` into `scripts/lib/core/`

Decompose the `1,360`-line `scripts/lib/okf-core.js` into six cohesive modules under `scripts/lib/core/`:

- `scripts/lib/core/frontmatter.js` — `parseFrontmatter`, `serializeFrontmatter`, `getConceptBody`, `normalizeActor`, `computeTrustTier`
- `scripts/lib/core/paths-and-bundles.js` — `resolveWorkspaceAndBundle`, `resolveResourceLocalPath`, `stripTrailingSep`, `isLogArchiveFile`, `isReservedBundleFile`, `collectConceptResourceUris`, `ROOT_HYGIENE_FILES`, `isRootHygieneFile`, `isOkfBundleDir`
- `scripts/lib/core/markdown.js` — `stripCodeFromBody`, `extractLinks`, `extractFootnoteRefs`, `walkConceptFiles` (parameterized to support skipping `archive/`, `index.md`, `log.md`, and optional frontmatter/body loading)
- `scripts/lib/core/git-drift.js` — `createGitDriftCore` and default exported helpers (`canonicalPath`, `getGitTopLevel`, `resolveGitScope`, `getRepoCommitTimeMap`, `getRepoDirtySet`, `getRepoDirtyOrigEntries`, `getGitCommitISO`, `getGitLastModifiedISO`, `isPathDirty`, `isCoModifiedInLatestCommit`, `getEffectiveConceptTime`, `getResourceEffectiveModifiedISO`, `resetGitCaches`)
- `scripts/lib/core/frontier-rules.js` — `IGNORED_FRONTIER_EXTENSIONS`, `IGNORED_FRONTIER_FILES`, `IGNORED_FRONTIER_DIRS`, `isBoilerplateFrontierFile`, `isHashedBuildAsset`, `compileGitignorePattern`, `loadGitignorePatterns`, `isCoveredByResource`
- `scripts/lib/core/telemetry.js` — `detectRuntimeMetadata`, `resolveTelemetryPath`, `resolveTelemetryArchivePath`, `recordTelemetry`, `debugLog`, `getFlagValue`

`scripts/lib/okf-core.js` becomes a thin ~45-line barrel re-exporting every symbol from `./core/*.js` so existing callers require zero breaking changes.

### 2.2 Sync & Skill-Boundary Updates (`scripts/sync-skills.js` & `scripts/check-js.js`)

- Update `scripts/sync-skills.js` (`syncSharedCoreModules`) to sync both `scripts/lib/okf-core.js` and `scripts/lib/core/*.js` into each of the 6 skill `scripts/lib/` directories (`okf-lint`, `okf-maintain`, `okf-query`, `okf-wayfinder`, `okf-learn`, `okf-visualize`), pruning stale files in `<skill>/scripts/lib/core/` during sync (and flagging them in `--check`).
- Update `scripts/sync-skills.js` tests in `scripts/test-parser.js` if needed to assert multi-file core sync and `--check` drift detection.
- Recursive installers (`install.ps1`, `install.sh`, `okf-maintain/scripts/lib/skill-updater.js`) already copy subdirectories recursively; verify via `scripts/tests/hardening-platform.test.js` and `scripts/check-js.js`.

### 2.3 Eliminate Cross-Skill Helper Duplication

- `okf-lint/scripts/lib/link-parser.js`: Remove duplicate definitions of `stripCodeFromBody`, `extractLinks`, `extractFootnoteRefs`, `isLogArchiveFile`, and `isReservedBundleFile`; import and re-export from `./okf-core.js` (or `./core/markdown.js` + `./core/paths-and-bundles.js`).
- `okf-visualize/scripts/visualize.js`: Remove custom `extractLinks` and `walkConcepts`; use shared `extractLinks` and `walkConceptFiles` from `./lib/okf-core.js` (preserving `visualize.js`'s `.md`-extensionless normalized relative path output).
- `okf-query/scripts/query.js`: Remove duplicated `getConceptBody`, `collectPrimaryResourceUris`/`collectSecondarySourceUris`/`collectConceptResourceUris`, `isRootHygieneFile`/`ROOT_HYGIENE_FILES`, and manual directory recursion in `scanConcepts`; delegate to `okf-core.js` while keeping `scanConcepts` exported on `query.js` for `scripts/eval-okf.js` compatibility.
- `okf-query/scripts/lib/search-ranker.js`: Accept `collectConceptResourceUris` via injection and default to `require('./okf-core.js').collectConceptResourceUris` rather than duplicating `defaultCollectConceptResourceUris`.

---

## 3. Entrypoint, Stop Gate & Test Suite Decomposition

Target module size: ~150–450 lines per file, single responsibility, shallow nesting, early returns, and preserved `module.exports`.

### 3.1 `okf-maintain/scripts/maintain.js` (`967` lines → ~220 lines)

- `okf-maintain/scripts/lib/maintain-subcommands.js` — Extract `--rotate-log`, `--bootstrap`, `--install-hooks`, `--verify` / `--stale-after` / `--clear-stale`, and `--evaluate` CLI subcommand handlers.
- `okf-maintain/scripts/lib/maintain-sync.js` — Extract the main bundle drift analysis, Drift Guard resolution, frontier update, concept indexing, log coalescing, steering sync, and `--viz` trigger pipeline.
- `okf-maintain/scripts/maintain.js` — Retain `resolveWorkspaceAndBundle`, `findBundlesOnOtherBranches`, `printHelp`, thin `main()` dispatch, and `module.exports`.

### 3.2 `okf-maintain/scripts/lib/hook-stop-gate.js` (`955` lines → ~240 lines)

- `okf-maintain/scripts/lib/hook-shell-classifier.js` — Shell segment splitting, quote/continuation/heredoc line parsing, command substitution extraction, wrapper stripping, read-only local/ops command detection, pure VCS/OKF shell classification, and remote/ops/OKF-write regex matching.
- `okf-maintain/scripts/lib/hook-transcript-inspector.js` — `extractUserText`, `isRealUserTurn`, and `inspectCurrentTurnForUnmaintainedOps`.
- `okf-maintain/scripts/lib/hook-stop-gate.js` — `findClosestOkfBundle`, steering notice filtering, `resolveSkillScript`, `evaluateStopGate`, `runStopGateCli`, `printHelp`, and `module.exports` (re-exporting classifier and inspector functions for backwards compatibility).

### 3.3 `okf-learn/scripts/learn.js` (`925` lines → ~250 lines)

- `okf-learn/scripts/lib/performance-evaluator.js` — `evaluateSkillsPerformance`, `resolveSkillLearningsPath`, `resolveLearnStatePath`, `readResetTimestampMs`, `recordSkillLearning`, `archiveFileBeforeClear`, `isOkfSkillsWorkspace`.
- `okf-learn/scripts/lib/learn-cli-modes.js` — Corpus warehouse/eval-miner/judge-queue mode handlers and formatted CLI reporting.
- `okf-learn/scripts/learn.js` — Clean CLI router, `printHelp`, and `module.exports` facade.

### 3.4 `okf-query/scripts/query.js` (`881` lines → ~200 lines)

- `okf-query/scripts/lib/file-matcher.js` — Multi-tier `--file` matching (Tier 1A primary concept match, Tier 1B resource/sources/attested match, suffix/basename fallback, Tier 2 directory match, Tier 2B root-hygiene/planning path match, and external-to-workspace checks).
- `okf-query/scripts/lib/output-budgeter.js` — UTF-8-safe truncation (`sliceToUtf8Bytes`), bounded TOC/excerpt generation (`buildBoundedToc`, `formatConceptBody`), concept header formatting, and multi-match budget allocation (`DEFAULT_MAX_OUTPUT_BYTES`, `MAX_DISPLAYED_MATCHES`).
- `okf-query/scripts/query.js` — CLI parsing, orchestration across `--log` / `--file` / `--search`, telemetry recording, `scanConcepts` export, and `module.exports`.

### 3.5 Test Suite Splits (`scripts/tests/`)

- Split `scripts/tests/lifecycle-hardening.test.js` (`1,685` lines) into:
  - `scripts/tests/hardening-hooks.test.js` (Stop Gate, SessionStart, and hook template tests)
  - `scripts/tests/hardening-platform.test.js` (`check-js`, `--rotate-log`, `install.ps1`/`install.sh`, `--install-hooks`, `--bootstrap`, `okf-visualize` CSP/sanitization)
- Split `scripts/tests/lifecycle-query-learn.test.js` (`1,408` lines) into:
  - `scripts/tests/lifecycle-query.test.js` (query ranking, budgeting, `--log`, and telemetry emission checks)
  - `scripts/tests/lifecycle-learn-audit.test.js` (telemetry nudge, `okf-learn` session audit, qualitative signals, and `--bind` auto-remediation checks)
- `scripts/test-lifecycle.js` auto-discovers all `*.test.js` files under `scripts/tests/`, so no runner config changes are needed.

---

## 4. Principled Retrieval Improvements (`okf-query/scripts/lib/search-ranker.js`)

### 4.1 Diagnosis of Current Golden Eval Misses

Running `npm run eval` reports `Raw=95.48`, `Reg=93.13`, `Retrieval=91.79` (`R@3=0.889`, `MRR=0.889`), `Classifier=100`, with 5 retrieval misses:
- `r29` (`prevent duplicate charge on network retry` → `billing-ledger.md`) and `r37` (`browser sidebar breadcrumb state` → `frontend-shell.md`): true vocabulary mismatches where expected concepts contain none of the query terms; these keep pure lexical evaluation non-saturated (`< 98.5`).
- `r30` (`blue green traffic drain abort` → `deploy-playbook.md`), `r43` (`outbound event delivery failure queue` → `notification-dispatcher.md`), and `r44` (`preventing api abuse burst traffic` → `api-gateway.md`): caused by three general ranking weaknesses:
  1. Raw `fullBlob.includes(tok)` matches short tokens inside unrelated hyphenated identifiers (e.g., `api` inside `x-api-key` in the 12KB `observability-telemetry.md`), inflating `tokenHitCount` so long cross-cutting docs win `partialMatches` over concise subsystem docs.
  2. `exactAndFullMatches` strictly hides high-relevance header/BM25 matches whenever a long cross-cutting doc happens to scatter all query tokens across unrelated body sections (`headerTokenHits === 0`).
  3. Adjacent query words separated by whitespace (`blue green`) do not get paired as hyphenated compounds (`blue-green`) in fallback rescue, and `headerRescue` omits `description` from `identityHeaderBlob`.

### 4.2 Planned Changes

1. **Word-boundary aware token matching:** Match alphabetic/short tokens on word boundaries (not arbitrary inside-identifier substrings like `x-api-key`) when computing `tokenHitCount` and header hits, preventing long-document false-positive inflation.
2. **Header + BM25 rescue alongside body-only full matches:** When a document qualifies for `exactAndFullMatches` solely via scattered body hits (`headerTokenHits === 0` and not exact phrase), include top header-matching `partialMatches` in the candidate pool so length-normalized BM25 and header weights (`title`, `tags`, `description`) can rank focused subsystem concepts fairly against 12KB cross-cutting docs.
3. **Hyphenated compound bigram & description rescue:** When primary/stemmed matches return empty, check adjacent query bigrams joined by `-` (e.g. `blue-green`) across header/description/body and allow selective rare-token rescue across `title`, `aliases`, `tags`, `relPath`, `sources`, and `description`.
4. **Non-saturation verification:** Confirm `npm run eval` improves `Retrieval` and `Reg` across splits while `scripts/tests/efficacy-loop.test.js` continues to pass its `all.rawCompositeScore < 98.5` check.

---

## 5. Verification, Sync & OKF Workflow Gates

1. Run `node scripts/sync-skills.js` and verify `npm run okf:sync:check` + `npm run check:js` pass with 0 errors.
2. Run `npm test` (`check:js`, `test-parser.js`, all `scripts/tests/*.test.js` suites, `test-course.js`) and `node scripts/eval-okf.js --min-score 88`.
3. Update `docs/okf/concepts/*.md` (`sources:` and architecture sections for affected skills) and append a dated entry to `docs/okf/log.md`, then run `node okf-maintain/scripts/maintain.js` and `node okf-lint/scripts/lint.js --drift` (0 errors, 0 warnings).
4. Commit logical changes on `feat/modularize-core-and-retrieval`, push to `origin`, open a PR, rebase-merge (`gh pr merge --rebase --delete-branch`), and fast-forward local `main`.
