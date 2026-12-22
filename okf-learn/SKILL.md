---
name: okf-learn
description: Use when evaluating agent or skill performance after a coding session, when the pre-completion maintain nudge reports session telemetry anomalies, or when the user asks to learn from a conversation, fix query misses, or improve OKF concepts and skills.
version: 1.10.0
---

# `okf-learn` Workflow

Close the self-improvement feedback loop across coding sessions by auditing passive CLI telemetry (`~/.okf/telemetry.jsonl`), cross-repo skill learning notes (`~/.okf/skill-learnings.jsonl`), and conversation transcripts (`transcript.jsonl`), distilling qualitative engineering lessons, and automatically remediating project bundle or `okf-skills` source code gaps.

## When to Invoke (`Agent-Invoked` vs. `Centralized Skill Evolution`)

1. **Conditional Agent-Invocation (Any Project Repo):**
   - Triggered automatically during the Pre-Completion Verification Gate when `node okf-maintain/scripts/maintain.js` prints `💡 [OKF Self-Improvement] Session telemetry recorded ... — invoke okf-learn`. By default outside `okf-skills`, `--latest` and telemetry are scoped to the **current workspace** so unrelated repositories' transcripts are never read unless `--all-workspaces` or an explicit `<conversation-id>` is passed.
   - **Action:** Run `node okf-learn/scripts/learn.js --bind <missed-file> --concept <concept-rel-path>` to fix project-level `query_miss` gaps immediately, or run `node okf-learn/scripts/learn.js --note "<finding>" --skill <skill-name>` if the friction requires a code/prompt change in `okf-skills`.
2. **Centralized Skill Evolution (Inside the `okf-skills` Repo):**
   - Triggered when the user runs `/okf-learn` or asks to evaluate/improve OKF skills from inside `okf-skills`.
   - **Smart `--latest` & `--recent` Multi-Runtime Discovery:** Inside `okf-skills` (or with `--all-workspaces`), `learn.js --latest --recent 5` scans Antigravity (`~/.gemini/antigravity-cli/brain/`) and Claude Code (`~/.claude/projects/<slug>/<session-id>.jsonl` / `$CLAUDE_CONFIG_DIR/projects/`), skips short `<6` step meta-sessions, auto-detects the transcript format (`antigravity` or `claude-code`), and evaluates the most recent substantive coding session(s) alongside `~/.okf/skill-learnings.jsonl` (or pass `--workspace <path>` to target one repository).

## Usage

> **Path Resolution:** When running outside the `okf-skills` repository, use the installed skills base path configured in the workspace's `AGENTS.md` (on Windows PowerShell, use `$HOME/...` or `C:/Users/<user>/...` rather than `~/`, as `node.exe` does not expand `~`).

```bash
# 1. Evaluate the most recent substantive coding session & passive telemetry (scoped to cwd outside okf-skills; add --all-workspaces for cross-repo)
node okf-learn/scripts/learn.js --latest [--recent 5] [--workspace <path> | --all-workspaces] [--bundle <path>]
npm run okf:learn -- --latest --recent 5

# 2. Evaluate a specific conversation ID (human-readable or JSON)
node okf-learn/scripts/learn.js <conversation-id> [--brain-dir <path>]
node okf-learn/scripts/learn.js <conversation-id> --json

# 3. Auto-bind a missed or newly discovered workspace file into a concept's sources:
node okf-learn/scripts/learn.js --bind <file-path> --concept <concept-rel-path> [--bundle <path>]

# 4. Queue a cross-repo skill improvement note from any project session:
node okf-learn/scripts/learn.js --note "<description of skill bug or ranking gap>" --skill <okf-query|okf-maintain|...> [--category <cat>]

# 5. Clear queued skill notes or reset the full telemetry + notes log:
node okf-learn/scripts/learn.js --clear-notes
node okf-learn/scripts/learn.js --reset

# 6. System-wide corpus efficacy warehouse, stratified judge & sanitized eval miner
node okf-learn/scripts/learn.js --corpus [--workspace <path> | --all-workspaces] [--force-reindex] [--json]
node okf-learn/scripts/learn.js --index-corpus [--quiet]
node okf-learn/scripts/learn.js --judge-queue [--limit 10] [--judge-cmd "<cmd>"] [--json]
node okf-learn/scripts/learn.js --record-judgment '<json-or-file>'
node okf-learn/scripts/learn.js --mine-eval [--out <path>]

# 7. Offline golden eval suite & autonomous convergence controller
npm run eval
node okf-learn/scripts/self-improve.js --status [--json]
node okf-learn/scripts/self-improve.js --propose [--json]
node okf-learn/scripts/self-improve.js --verify-candidate --hypothesis "<text>" --cluster "<id>" [--simplification] [--record]
node okf-learn/scripts/self-improve.js --check-canary [--version <ver>] [--json]
node okf-learn/scripts/self-improve.js --dispatch-antigravity [--dry-run] [--model pro]
node okf-learn/scripts/self-improve.js --wake [--reason "<text>"]

# 8. Show CLI usage and options (or when invoked as /okf-learn --help):
node okf-learn/scripts/learn.js --help
```

## Quick Reference

| Command / Flag | Action | Modifies Files? |
|---|---|---|
| `--latest` (or no args) | Evaluates the most recent substantive (`>=6` step) post-reset session (scoped to current workspace outside `okf-skills`; pass `--all-workspaces` for cross-repo) + telemetry | No |
| `--recent [N]` | Summarizes the last `N` (default `5`) substantive sessions (`inferredWorkspace`, gate score, friction) | No |
| `<conversation-id>` | Evaluates a specific conversation transcript + telemetry | No |
| `--bind <file> --concept <md>` | Adds `<file>` to `<md>`'s `sources:` frontmatter (if not already bound) and refreshes `generated.at` | Yes (concept file) |
| `--note "<msg>" [--skill <name>]` | Appends a cross-repo skill improvement item to `~/.okf/skill-learnings.jsonl` | Yes (`skill-learnings.jsonl`) |
| `--clear-notes` | Clears `~/.okf/skill-learnings.jsonl` after skill improvements are applied | Yes (`skill-learnings.jsonl`) |
| `--reset` | Archives non-empty `telemetry.jsonl` / `skill-learnings.jsonl` to `*.prev.jsonl`, clears active logs, and advances `resetAt` in `~/.okf/learn-state.json` (never touches `warehouse/telemetry-archive.jsonl`) | Yes (archives, logs & state) |
| `--corpus` | Incrementally indexes all Antigravity & Claude Code conversations into `~/.okf/warehouse/corpus-index.json` and emits cohort efficacy comparisons, concept utility, and ranked failure clusters | Yes (warehouse index) |
| `--index-corpus [--quiet]` | Fast incremental warehouse update intended for non-blocking `Stop` hooks | Yes (warehouse index) |
| `--judge-queue [--limit N]` | Emits stratified LLM-as-a-Judge evidence packets (`high_friction`, `okf_clean`, `non_okf_baseline`), optionally running `--judge-cmd` | With `--judge-cmd` |
| `--mine-eval` | Exports sanitized query-miss and user-correction candidates to `~/.okf/warehouse/mined-eval-candidates.json` | Yes (warehouse JSON) |
| `self-improve.js --status` | Reports `ACTIVE` / `DORMANT` convergence mode, patience counter, cohort deltas, offline eval scores, and top failure clusters | Yes (convergence state) |
| `self-improve.js --propose` | Saves baseline eval snapshot and proposes the next highest-impact hypothesis (or simplification cycle) until Pareto convergence triggers `dormant` mode | Yes (baseline snapshot) |
| `self-improve.js --verify-candidate` | Runs Gate 1 (`check:js`, `test`, `okf:sync:check`, `okf:lint:drift`) + Gate 2 (`eval-okf.js`), enforcing `minEpsilon`, complexity penalty, and periodic holdout audits | With `--record` |
| `--json` | Emits structured JSON report (`conversation`, `recentSessions`, `telemetry`, `skillLearningsQueue`, `learningSignals`, `recommendations`) | Same as mode |

## 4-Step Retrospective Playbook

1. **Run the Session & Telemetry Audit**
   - Execute `node okf-learn/scripts/learn.js --latest --json` to focus on the last substantive session (or pass `--recent 5` only when explicitly auditing multi-session trends).
   - Inspect `conversation.friction`, `telemetry`, `skillLearningsQueue`, `learningSignals`, and `recommendations`.

2. **Extract Qualitative Engineering Lessons**
   - Review `learningSignals.userCorrections` and `friction.toolErrors` from the report.
   - Identify durable domain rules, third-party format quirks, platform constraints, or workflow corrections that surfaced during debugging or user feedback.
   - Codify recurring bug classes or missed edge cases as `# Guardrails & Anti-Regression Checklist` items inside the existing `Playbook` or `Subsystem` concept already bound (`resource:`/`sources:`) to those files—rather than an unqueried standalone "mistakes" file—so `okf-query --file` injects them automatically before future edits.

3. **Remediate Bundle or Skill Source Code Gaps**
   - **In a Project Workspace (Bundle Remediation):**
     - Bind missed paths in `friction.queryMisses` or `telemetry.queryMisses` using `node okf-learn/scripts/learn.js --bind <file> --concept <concept>`.
     - Split any concept in `learningSignals.oversizedConcepts` (`>12KB`) or `friction.contextBloat` into focused sub-concepts.
     - If you discover a limitation in an OKF CLI script or `SKILL.md` while working in another repo, queue it via `node okf-learn/scripts/learn.js --note "<message>" --skill <skill-name>`.
   - **In the `okf-skills` Repository (Skill Source Evolution):**
     - Implement code/prompt fixes for `skillLearningsQueue`, `telemetry` anomalies, and `recentSessions` friction directly in `okf-*/scripts/*.js` and `okf-*/SKILL.md`.
     - Add regression tests to `scripts/test-lifecycle.js`.
     - **Sanitize Test Fixtures & Changelog Entries (MANDATORY):** Never copy real project names, client/company identifiers, OS usernames, private LAN IPs (`192.168.x.x`), machine-specific drive URIs (`file:///<Drive>:/...`), or real session UUIDs from audited transcripts into `scripts/test-*.js`, `docs/okf/log.md`, or `docs/okf/concepts/`. Always anonymize them into generic fixtures (`webapp`, `GatewayService`, `Acme`, `jdoe`, `192.0.2.10`, `00000000-0000-4000-8000-000000000001`). This is enforced automatically by `scripts/sync-skills.js --check` during `npm test`.

4. **Verify, Follow Repo Git Workflow & Reset Once Findings Are Handled**
   - If you edited files in the current workspace, run `node okf-maintain/scripts/maintain.js` and `node okf-lint/scripts/lint.js --drift` (must report 0 errors and 0 warnings).
   - When modifying `okf-skills`, run `npm test` and follow the repository's Git PR workflow (`git checkout -b feat/...`, commit, `git push -u origin HEAD`, `gh pr create`; rebase-merge via `gh pr merge --rebase --delete-branch` and `git checkout main; git pull --ff-only; git fetch --prune` when authorized by the repository's workflow / user), then deploy updated skills via `node okf-maintain/scripts/maintain.js --upgrade --skills`.
   - **Reset Once Findings Are Handled:** Once findings are remediated, queued via `--note`, or confirmed clean/dismissed, execute `node okf-learn/scripts/learn.js --reset` so active telemetry (`~/.okf/telemetry.jsonl`), skill notes (`~/.okf/skill-learnings.jsonl`), and the session history watermark (`~/.okf/learn-state.json`) advance for the next session (prior non-empty logs are preserved in `*.prev.jsonl`).
