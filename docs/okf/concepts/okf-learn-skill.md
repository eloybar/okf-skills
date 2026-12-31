---
type: Skill
title: OKF Learn Skill
description: Audits session transcripts and passive CLI telemetry to extract qualitative lessons and auto-remediate bundle and skill friction.
resource: okf-learn/SKILL.md
status: stable
tags: [self-improvement, telemetry, evaluation, learning]
generated:
  by: Antigravity/4.0
  at: 2026-12-31T13:06:26.440Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - okf-learn/scripts/learn.js
  - okf-learn/scripts/lib/
  - scripts/test-lifecycle.js
---

# Overview
The `okf-learn` skill closes the retrospective self-improvement loop in [The Knowledge Loop Lifecycle](/concepts/knowledge-loop.md). While [OKF Maintain Skill](/concepts/okf-maintain-skill.md) performs mechanical post-edit sync, `okf-learn` inspects coding session transcripts (`transcript.jsonl`), passive zero-token CLI telemetry (`~/.okf/telemetry.jsonl`), and cross-repo notes (`~/.okf/skill-learnings.jsonl`) to surface and remediate documentation and tooling friction.

# Architecture & Internal Modules
Orchestrated by [`okf-learn/scripts/learn.js`](/okf-learn/scripts/learn.js) with zero-dependency modules under [`okf-learn/scripts/lib/`](/okf-learn/scripts/lib/):
- `okf-core.js` + `core/` — synced byte-for-byte from `scripts/lib/okf-core.js` and `scripts/lib/core/` (frontmatter, paths, markdown, git-drift, frontier-rules, and telemetry).
- `performance-evaluator.js` — implements `--evaluate` / `--latest` transcript/telemetry scoring, gate-compliance metrics, and prioritized self-improvement recommendations.
- `learn-cli-modes.js` — implements `runCorpusModes` (for `--index-corpus`, `--corpus`, `--mine-eval`, and `--judge-queue`) plus `printAuditReport` console audit formatting, while `learn.js` retains `--clear-notes`, `--reset`, `--note`, `--bind`, `--recent`, and `--json` dispatch.
- `transcript-discovery.js` — multi-runtime discovery across Antigravity (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`) and Claude Code (`~/.claude/projects/`, `~/.claude-*/projects/`, `$CLAUDE_CONFIG_DIR/projects/`), ranking by `lastActivityMs` and skipping meta/subagent/aborted/pre-reset transcripts.
- `transcript-analyzer.js` — parses Antigravity and Claude Code formats (deduplicating `message.usage` by `message.id`, counting only `user`/`assistant` records toward `stepCount`, skipping `<local-command-caveat>`-preceded local slash commands), computes gate compliance, friction, and efficacy proxies.
- `transcript-helpers.js` — `sanitizeUserTurnText`, `isSyntheticUserTurn` (including `Stop hook feedback:`, `<local-command-caveat|stdout|stderr>`, and known Claude Code local UI slash commands such as `/add-dir`), `isUserCorrectionTurn`, `isManualMaintainUserTurn`, `hasConceptCitation` (matches path-prefixed `` `.../okf` `` bundle dirs without trailing slash; excludes `docs/okf/log.md` and `docs/okf/SKILL.md`), `isOkfBundleReadPath`, `countCommandPreWorkQueries`, `measureOkfContextBlockBytes` (anchors strictly to column-0 `^=== OKF CONTEXT BLOCK (\d+ concept(s) found) ===$` and `^={40}$` lines so `rg`/diff/test-fixture snippets never trigger `truncatedQueries` or inflate `okfContextBytes`), `collectWorkspaceConceptHints`, and `filterRawLinesAfterReset`.
- `shell-classifier.js` — `isPureOkfShellCommand` rejects unquoted pipes (`|`) and file redirections (`>`/`>>`) while allowing benign stderr redirects (`2>&1`, `2>/dev/null`, `2>$null`, `*>$null`), and handles PowerShell `if ($LASTEXITCODE ...)` blocks.
- `bundle-remediation.js` — `--bind` source-binding auto-remediation preserving CRLF/LF.
- `corpus-warehouse.js` (`WAREHOUSE_ANALYZER_VERSION = '1.0.5'`), `judge-pipeline.js`, `convergence-engine.js`, `eval-miner.js` — documented in [OKF Efficacy & Convergence Engine](/concepts/okf-efficacy-engine.md).

# CLI Modes
- **Audit (`node okf-learn/scripts/learn.js [<id> | --latest] [--recent [N]] [--workspace <path> | --all-workspaces] [--exclude <id>] [--brain-dir <path>] [--json]`)**:
  - Outside `okf-skills`, `--latest`, `--recent`, and telemetry default to the active workspace via `matchesWorkspaceFilter` (override with `--workspace` or `--all-workspaces`).
  - `--latest` selects the newest substantive session (`>= 6` steps, skipping `<6` step meta-sessions, single-turn `/okf-learn`, 0-`USER_INPUT` subagent runs, 0-reply aborts, and pre-reset sessions); `--recent [N]` summarizes the last `N` (default `5`), including `stopGateBlocks` and `userCorrections` counts.
  - Emits `conversation.warning` on missing or unrecognized transcript schemas.
- **Auto-Bind (`--bind <file> --concept <concept-rel-path> [--bundle <path>]`)**: Appends `<file>` to the concept's `sources:` frontmatter and refreshes `generated.at` so future [OKF Query Skill](/concepts/okf-query-skill.md) `--file` lookups resolve at Tier 1.
- **Skill Notes (`--note "<message>" [--skill <name>] [--category <cat>]`)**: Queues cross-repo findings to `~/.okf/skill-learnings.jsonl` (overridable via `OKF_SKILL_LEARNINGS_PATH` or `--learnings`).
- **Reset (`--clear-notes | --reset`)**: `--clear-notes` empties `skill-learnings.jsonl`; `--reset` archives non-empty active logs to `*.prev.jsonl`, clears them, and advances `resetAt` in `~/.okf/learn-state.json` (overridable via `OKF_LEARN_STATE_PATH` or `--state`) without touching `warehouse/telemetry-archive.jsonl`.

# Signals & Guardrails
- **Gate Compliance**: Scores `sessionStartLint`, `preWorkQueries` (`query.js`, `wayfinder_taxonomy.js`, bundle reads, non-mutating `cd .../okf` shell reads), `conceptCitations` (including ancestor bundles up to 5 levels up), and `preCompletionMaintain` (`manualMaintainInvoked` flags post-work user `/okf-maintain` rescues as `MISS` at 75%, while Turn-1 `/okf-maintain` sessions and pure read-only Q&A still pass) across `Bash`/`run_command` and Windows `PowerShell`/`pwsh`. Post-`resetAt` slices carry forward pre-reset queries/citations.
- **Quantitative Friction**:
  - `queryMisses` (`file` vs. `search`, excluding hygiene dotfiles, steering files, planning/`scratch`/`scratchpad` dirs, and external-to-workspace/OS temp paths via workspace-aware `isRootHygieneQueryTarget`, and misses resolved by exact filename or directory-prefix bindings across `resource`/`sources`/`computation`/`executor.resource`/`attester.resource` in `isQueryMissResolvedInBundle`).
  - `fallbacksUsed`, `contextBloat` (`>40 KB` per individual `OKF CONTEXT BLOCK`), `truncatedQueries` (`9.5 KB–40 KB` Antigravity truncated blocks), `slowCommands` (pure-OKF backgrounded calls only), `stopGateBlocks` (`[OKF Stop Gate]` feedback turns classified as `lint-drift`, `unmaintained-ops`, or `other` without inflating `userTurnCount` or `userCorrections`), and `toolErrors` (ignoring cancelled prompts).
  - Passive telemetry tracks `queryMisses`, `fallbacksUsed`, `contextBloats`, `slowRuns`, and `driftGuardBlocks` (`blockedCount`), synthesizing prioritized `HIGH`/`MED`/`LOW` recommendations (annotating external-workspace misses with `[in <workspace>]`).
- **Qualitative Learning Signals**:
  - `userCorrections`: strips synthetic/meta records, pasted logs, code fences, `/okf-*` commands, forwarded external message/report headers (`"i received the following message:"`, `"the following was reported:"`), numbered `yes`/`no` answers, elliptical `"don't."` replies, and benign phrasing (`"should be fine"`, `"don't forget"`, `"I don't have it"`), while catching regressions (`"no longer"`, `"Actually,"`/`"Wait,"`/`"Hold on,"` corrections, `"rather than"`, `"please undo/revert"`, `"you missed"`, `"that broke"`, `"why did you ... instead of"`, `"why was it missed"`), agent-directed `"wrong"` phrases (`"that's wrong"`, `"you edited the wrong ..."`, `"wrong file/concept/path/..."` without flagging domain bug descriptions), and omission/manual-intervention complaints (`"why didn't you"`, `"why wasn't"`, `"why was ... not"`, `"had to manually/explicitly call"`, `"why did I have to"`). Guarded by `hasAssistantTurn || conversation.userTurnCount > 1 || hadPreResetHistory` in `transcript-analyzer.js` (ignoring timestampless pre-reset envelope records) so Turn-1 initial bug reports are never misclassified as corrections even after `okf-learn --reset`.
  - `oversizedConcepts`: flags active bundle concepts with body `> 12 KB`.
- **Mandatory Fixture Sanitization**: Anonymize all real project names, usernames, LAN IPs, drive URIs, and session UUIDs before adding fixtures, concepts, or `log.md` entries (`verifyPublicRepoSanitization` in [Skill Lifecycle & Documentation Synchronization Playbook](/concepts/skill-catalog-sync.md)).
