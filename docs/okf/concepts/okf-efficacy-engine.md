---
type: Subsystem
title: OKF Efficacy & Convergence Engine
description: System-wide telemetry warehouse, transcript efficacy proxies, offline golden eval suite, stratified LLM judge pipeline, and Pareto-optimal autonomous convergence controller.
resource: okf-learn/scripts/self-improve.js
status: stable
tags: [efficacy, telemetry, corpus, evaluation, convergence, self-improvement]
generated:
  by: Antigravity/4.0
  at: 2026-12-24T13:43:35.465Z
verified:
  - by: Antigravity/4.0
    at: 2026-12-22T15:34:56.622Z
sources:
  - okf-learn/scripts/lib/corpus-warehouse.js
  - okf-learn/scripts/lib/judge-pipeline.js
  - okf-learn/scripts/lib/convergence-engine.js
  - okf-learn/scripts/lib/eval-miner.js
  - scripts/eval-okf.js
  - evals/
  - scripts/tests/efficacy-loop.test.js
  - templates/hooks/
---

# Overview
The OKF Efficacy & Convergence Engine upgrades [OKF Learn Skill](/concepts/okf-learn-skill.md) from single-session gate-compliance auditing into a full-corpus, longitudinal efficacy measurement and bounded autonomous self-improvement loop in [The Knowledge Loop Lifecycle](/concepts/knowledge-loop.md).

# Architecture

## 1. Joinable Telemetry & Append-Only Archive
- Shared core helpers in `scripts/lib/okf-core.js` (`detectRuntimeMetadata`, `resolveTelemetryArchivePath`, `recordTelemetry`) enrich every CLI event with `conversationId`, `runtime`, `model`, and cached `okfVersion` without spawning subprocesses.
- Events append simultaneously to the triage inbox (`~/.okf/telemetry.jsonl`, cleared by `learn.js --reset`) and the non-destructive archive (`~/.okf/warehouse/telemetry-archive.jsonl`).
- [OKF Query Skill](/concepts/okf-query-skill.md) logs per-concept hit metadata (`matchedConcepts: [{ file, tier, bytes }]`) for concept utility tracking.

## 2. Transcript Efficacy Proxies & Incremental Corpus Warehouse
- `okf-learn/scripts/lib/transcript-analyzer.js` adds `firstTimestampIso`, `lastTimestampIso`, and `conversation.efficacy` (`readsBeforeFirstEdit`, `totalNonOkfReads`, `filesModified`, `reworkEdits`, `okfContextBytes`, `injectedConcepts`, `citedInjectedConcepts`, `conceptUtilizationRate`, `hasOkfBundleInWorkspace`, `usedOkf`, `userCorrectionRate`, `toolErrorRate`).
- `usedOkf` is derived strictly from observed OKF activity (`lint --drift`, `maintain.js`, `preWorkQueries`, or `okfContextBytes`) so read-only non-OKF sessions are never misclassified as OKF users.
- `okf-learn/scripts/lib/corpus-warehouse.js` maintains `~/.okf/warehouse/corpus-index.json` keyed by `(conversationId, mtimeMs, analyzerVersion)`, joins archived telemetry events by `conversationId`, assigns chronological/workspace-held-out `train`/`val`/`holdout` splits, computes deterministic `bootstrapMeanCI` and `mannWhitneyU` cohort comparisons, tracks per-concept utility flags (`healthy`, `low-utility`, `oversized`), and ranks `failureClusters` by `frequency * severityWeight`.

## 3. Offline Golden Eval Suite & Sanitized Miner
- `scripts/eval-okf.js` (`npm run eval`, gated in `.github/workflows/okf-test.yml` via `--min-score 88`) runs strictly anonymized fixtures in `evals/fixtures/bundle/` (12 concepts including an oversized >12 KB `observability-telemetry.md` exercising section excerpting and a deprecated `legacy-xml-gateway.md` distractor) against `evals/datasets/retrieval.json` (45 cases including adversarial vocabulary mismatches, disambiguation, and empty/hygiene cases) and `evals/datasets/classifier.json` (66 cases covering subtle corrections, false-positive traps, PowerShell/POSIX shell pipelines, and citation edges) across `train`, `val`, and `holdout` splits.
- Computes `regularizedScore = rawCompositeScore - lambda * normalizedComplexity`, penalizing `SKILL.md` byte size and heuristic classifier line count to discourage prompt/regex bloat.
- `scripts/tests/efficacy-loop.test.js` enforces both healthy baseline floors and non-saturation (`all.rawCompositeScore < 98.5`) so the benchmark retains genuine headroom.
- `okf-learn/scripts/lib/eval-miner.js` exports anonymized query-miss and user-correction candidates to `~/.okf/warehouse/mined-eval-candidates.json` without writing private workspace data into tracked repo files.

## 4. Stratified LLM-as-a-Judge Pipeline
- `okf-learn/scripts/lib/judge-pipeline.js` validates and persists structured judgments (`okfAttribution`, `rootCauseBucket`, `confidence`, `missedKnowledge`, `suggestedAction`) in `~/.okf/warehouse/judgments.jsonl`.
- `buildStratifiedJudgeQueue` allocates packets across `high_friction` (60%), `okf_clean` (20%), and `non_okf_baseline` (20%) strata, with optional synchronous execution via `--judge-cmd`.

## 5. Autonomous Self-Improvement Controller & Stopping Rule
- `okf-learn/scripts/lib/convergence-engine.js` and standalone CLI `okf-learn/scripts/self-improve.js` (`npm run okf:improve`) run a 3-gate acceptance loop with hypothesis tracking in `~/.okf/warehouse/experiments.jsonl`:
  - **Gate 1**: `check:js`, `npm test`, `okf:sync:check`, and `okf:lint:drift`.
  - **Gate 2**: `scripts/eval-okf.js` must clear `minEpsilon` on `val` without sub-metric regressions, pass periodic `holdout` audits (every 3rd acceptance), or pass an Occam's Razor simplification cycle (lower `normalizedComplexity` with flat `val` score).
  - **Gate 3**: `--check-canary` compares live session efficacy across `okfVersion` cohorts using `mannWhitneyU` and `bootstrapMeanCI`.
- **Convergence & Wakeup**: Transitions `active -> dormant` when the irreducible floor is met or `patienceCount >= maxPatience` (5 consecutive non-accepted cycles), recording `baselineHoldoutEvalScore`; automatically wakes `dormant -> active` on rolling 20-session efficacy drift (`> max(2 * stdDev, 5.0)`), unrecognized transcript schemas, or holdout eval regressions (`> 2.0` drop below recorded `baselineHoldoutEvalScore`, avoiding infinite wakeup loops on plateau-dormant states).
- **Dispatch**: `--dispatch-antigravity` skips work while `dormant` and posts a `ConversationService/CreateConversation` payload (or prints it with `--dry-run`) when `active`.
