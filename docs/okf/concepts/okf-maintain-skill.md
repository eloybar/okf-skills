---
type: Skill
title: OKF Maintain Skill
description: Automatically validates OKF concept bundles and ensures code changes don't rot the documentation.
resource: okf-maintain/SKILL.md
tags: [maintenance, automation, sync]
generated:
  by: Antigravity/4.0
  at: 2026-12-12T15:59:30.977Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - okf-maintain/scripts/maintain.js
  - okf-maintain/scripts/lib/
  - okf-maintain/scripts/prune.js
  - okf-maintain/scripts/upgrade.js
  - scripts/test-lifecycle.js
---

# Overview
The `okf-maintain` skill runs post-edit to verify that codebase modifications match the state of OKF concepts, and consolidates concept verification (`--verify` & `--stale-after`), lifecycle pruning (`--prune`), and v0.2 bundle/skill upgrades (`--upgrade`, `--skills`) into a single unified maintenance skill. It provides both an automated CLI maintenance script ([`maintain.js`](/okf-maintain/scripts/maintain.js)) for rapid mechanical upkeep and guided workflows for authoring new concepts when architecture changes.

# Architecture & CLI Automation
- **Script & Internal Modules**: Orchestrated by [`okf-maintain/scripts/maintain.js`](/okf-maintain/scripts/maintain.js) with cohesive zero-dependency internal modules under [`okf-maintain/scripts/lib/`](/okf-maintain/scripts/lib/) (`git-drift.js` with memoized `canonicalPath` normalization, `frontier.js`, `verify.js`, `steering.js`, `telemetry-nudge.js`) and auto-synced shared core blocks (`frontmatter`, `telemetry`, `resource-path`, `git-drift`, `frontier-filter`) from `scripts/lib/okf-core.js`.
- **Standard Sync (`node okf-maintain/scripts/maintain.js [--ack-no-doc-change [--ack-reason "<why>"]]`)**:
  - **Drift & `[OKF Drift Guard]`**: Detects concept drift across `resource`, `sources` (string/object entries, concept-to-concept dependencies via `getResourceEffectiveModifiedISO`, and auto-healing hashed `assets/` bundles via `healStaleHashedAssetBindings`), `computation`, `executor.resource`, and `attester.resource` (decoding `%20`, ignoring `git:`/URLs, exempting `log.md`/`index.md`/`viz.html`). Uses batched `git log` (`okf-gitlog-v2` cache in `os.tmpdir()` scoped via `resolveGitScope`), same-commit co-modification tolerance (`isCoModifiedInLatestCommit`), and working-tree `git status`. Enforces `hasConceptSemanticEdit` (using `getRepoDirtySet` and cached `getRepoHeadTreeSet`) to block silent timestamp rubber-stamping unless prose/frontmatter changed or `--ack-no-doc-change` is passed.
  - **Frontier Surgery**: Detects unindexed active concepts (`findUnindexedConcepts` / `updateIndexConcepts`) and scans undocumented files using the shared `frontier-filter` core (`IGNORED_FRONTIER_EXTENSIONS`, `IGNORED_FRONTIER_FILES`, `IGNORED_FRONTIER_DIRS`, `isBoilerplateFrontierFile`, `isHashedBuildAsset`, ancestor `.gitignore` via `compileGitignorePattern`, skipping nested bundles/git repos). Treats bound directories and bundle-mentioned paths (`isAcknowledgedInBundle`) as covered, edits only single-line auto-generated `- \`path\` — Undocumented codebase file.` bullets in `## Not yet specified`, and preserves curated notes/prose byte-for-byte.
  - **Steering, Log & Lint**: Reports outdated steering files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `GEMINI.md`) without modifying them unless `--sync-steering` is passed (upgrading to `TARGET_STEERING_VERSION`, decoupled from `package.json` suite patch releases so non-template releases do not trigger steering churn, and refusing replacement via `skippedCustomContent` / `unexpectedHeadings` whenever the target span contains non-template or mismatched-level headings), coalesces mechanical sync actions (`steering`, `timestamps`, `indexed`, `frontier (+X new, -Y removed, Z already listed)`) into a single `` `okf-maintain`: `` line in `log.md` (respecting chronological vs. reverse-chronological ordering), verifies via in-process `okf-lint --drift`, and rebuilds `viz.html` only when `--viz` is passed. Supports `--bundle <path>` or positional sub-package paths and prints cross-branch recovery hints (`findBundlesOnOtherBranches`) when no bundle exists on the current branch.
- **Audit (`--check`)**: Exits `1` if drift, `unindexedConcepts`, `unindexedFrontier`, or `outdatedSteering` are found (directing outdated steering notices to `--sync-steering` after user approval).
- **Verification (`--verify [<path[,path2]> | --all-stale | --all] [--by <actor>] [--stale-after <days>d|YYYY-MM-DD|ISO|none] [--clear-stale] [--json]`)**: Stamps `verified:` (defaulting `--by` to `process:okf-maintain` so omitted `--by` produces `machine-confirmed`, requiring explicit `--by human:<id>` for `human-reviewed`), refreshes `generated.at`, rolls expired `stale_after` forward by `+90d` by default, logs the verification, and runs `okf-lint --drift`.
- **Pruning (`--prune`) & Upgrade (`--upgrade [--skills | --self | --all]`)**: Delegates to [`prune.js`](/okf-maintain/scripts/prune.js) ([OKF Prune Skill](/concepts/okf-prune-skill.md)) and [`upgrade.js`](/okf-maintain/scripts/upgrade.js) ([OKF Upgrade Skill](/concepts/okf-upgrade-skill.md)). Legacy `timestamp:` migration defaults `generated.by` to `process:okf-upgrade` unless `--user <id>` is passed.
- **Evaluation (`--evaluate [id | --latest] [--brain-dir <path>] [--json] [--reset]`) & Nudge**: Evaluates transcripts and `~/.okf/telemetry.jsonl` (`OKF_TELEMETRY_PATH`, `OKF_DISABLE_TELEMETRY=1`) and emits `[OKF Self-Improvement]` nudges when anomalies occur (excluding hygiene/steering/planning paths via `isRootHygieneQueryTarget`).

# Steering Template
`buildSteeringDirectivesBlock(bundleRelPath, targetVersion, skillsBase)` renders the steering block (~450 tokens) in order: `## 📂 Knowledge Bundle / OKF` (bundle path, closest-parent `okf/` rule, and the `--drift` gate that skips pure read-only Q&A and runs before planning or editing code), `## ⚡ Pre-Work Grounding Gate` (1 Search, 2 Per-file context, 3 Cite, 4 Model-Tier Routing) and `## ⚡ Pre-Completion Verification Gate` (1 Semantic Concept & Source Binding Upkeep, 2 Maintain — noting `--viz` to rebuild `viz.html`, 3 Lint — 0 errors/warnings except outdated steering notices awaiting user approval for `--sync-steering`, noting `;` chaining in Windows PowerShell), then the version tag (`v1.9.3`).
- **Runnable commands**: `resolveSkillsBase(workspaceRoot, options)` builds the script path prefix from `maintain.js`'s own install location and any `existingContent` in the steering file (extracted by `extractExistingSkillsBase` scoped to non-fenced lines inside the steering region first). The prefix is empty when the skills live in the workspace root, workspace-relative when installed inside the repo, and portable `"$HOME/..."` across both Windows (PowerShell 5.1/7+, Git Bash) and POSIX (Bash/Zsh) when under the user's home directory—never writing hardcoded per-user paths (`C:/Users/<user>/...` or `/Users/<user>/...`) into committed steering files. When `existingContent` already references a valid skills base (such as `~/.agents/skills/` or `$HOME/.agents/skills/`), `--sync-steering` preserves that shared base (upgrading `~/` to `$HOME/` on Windows) instead of overwriting it with the invoking agent's profile-specific directory; for new blocks or healed hardcoded user paths, `$HOME/.agents/skills/` is preferred when installed. `buildSteeringDirectivesBlock` double-quotes script invocations whenever the path contains `$` or whitespace, and omits quotes for `~/` or bare relative paths. The bundle path is written workspace-relative with no leading slash (e.g. `docs/okf`).
- **Anchored replacement & custom-heading guard**: `inspectAndSyncSteeringFile` locates OKF steering headings with fence-aware line-start matching (`findFirstOkfHeading`) and inspects the span before replacing via `findUnexpectedHeadings`. If the span contains non-template headings, mismatched heading levels (e.g., `### Pre-Work Grounding Gate` or hand-written `### Architecture Notes`), or an inverted version comment preceding an OKF heading, sync refuses replacement (`skippedCustomContent: true`, `unexpectedHeadings`) and surfaces the skipped file in `maintain.js` so custom sections are never deleted or duplicated.
- **Compatibility contract**: `okf-lint` and `okf-maintain --check` require the strings `Pre-Work Grounding Gate`, `Pre-Completion Verification Gate`, `Model-Tier Routing` and the `<!-- okf-steering-version: X -->` tag. `scripts/test-lifecycle.js` also asserts `Semantic Concept & Source Binding Upkeep`. Keep all of these when editing the template.
- Helpers exported from `maintain.js` (`steering.js`): `inspectAndSyncSteeringFile`, `buildSteeringDirectivesBlock`, `resolveSkillsBase`, `extractExistingSkillsBase`, `isHardcodedUserHomePath`, `findUnexpectedHeadings`.

# Workflow
1. **Guard check**: Verifies the bundle directory exists (in this repo, `/docs/okf`).
2. **Scan changes**: Maps modified or newly added code files, API routes, computation scripts, or database schemas to OKF concepts.
3. **Update concepts**: Updates frontmatter metadata (especially the `generated` block) and documents new facts/schemas.
4. **Scale & Refactor Links**: Detects scale transitions (from flat to nested when concept count passes 10) and refactors all relative link references accordingly.
5. **Update reserved files**: Appends to `log.md` and indexes new files/directories in `index.md`.
6. **Verify conformance**: Ensures all concept files carry a valid `type` in their YAML frontmatter.
