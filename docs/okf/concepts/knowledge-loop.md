---
type: Concept
title: The Knowledge Loop Lifecycle
description: The closed-loop process of bootstrapping, steering, maintaining, and visualizing codebase knowledge.
resource: README.md
tags: [architecture, loop, feedback]
generated:
  by: Antigravity/4.0
  at: 2026-12-31T13:06:26.440Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - scripts/lib/okf-core.js
  - scripts/lib/core/
  - scripts/sync-skills.js
  - scripts/test-lifecycle.js
  - scripts/tests/
  - scripts/test-parser.js
  - package.json
  - .github/workflows/okf-test.yml
  - templates/hooks/
---

# Overview
The knowledge loop lifecycle binds the OKF skills together into a continuous self-documenting pipeline backed by the modular shared core under [`scripts/lib/core/`](/scripts/lib/core/) (`frontmatter.js`, `paths-and-bundles.js`, `markdown.js`, `git-drift.js`, `frontier-rules.js`, `telemetry.js`), re-exported via the backwards-compatible [`scripts/lib/okf-core.js`](/scripts/lib/okf-core.js) barrel and synchronized across all scripted skills by [`scripts/sync-skills.js`](/scripts/sync-skills.js):

1. **OKF Specification**: Standardized by the [OKF Specification v0.2](/concepts/okf-specification.md) and operationalized by [OKF Core Skill](/concepts/okf-skill.md).
2. **Initial Bundle Creation**: Bootstraps the concept files and directory structure using [OKF Core Skill](/concepts/okf-skill.md).
3. **Guided Wizard Onboarding**: Guided by the [OKF Wayfinder Skill](/concepts/okf-wayfinder-skill.md) to interview developers and capture tribal knowledge.
4. **Agent Steering & Deterministic Hook Gates**: Enforces mandatory Pre-Work Grounding Gates and Pre-Completion Verification Gates (including live troubleshooting/device/server ops and durable findings) via `AGENTS.md`, `CLAUDE.md`, or IDE rules, optionally upgraded to deterministic enforcement via [`templates/hooks/`](/templates/hooks/README.md). One-command setup/upgrade via `/okf` (`okf-maintain --bootstrap`, auto-detecting `git` + active agent hooks and skipping already-installed user-global hooks) or directly via `okf-maintain --install-hooks [git|claude|antigravity|all] [--scope project|user]` (honoring `$CLAUDE_CONFIG_DIR`, `SessionStart` setup-drift detection via `hook-session-start.js`, and `Stop` enforcement via `hook-stop-gate.js`).
5. **Context Retrieval**: Runs [OKF Query Skill](/concepts/okf-query-skill.md) to automatically fetch and inject relevant concepts into agent prompts.
6. **Model-Invoked Maintenance**: Automated post-edit checks run by [OKF Maintain Skill](/concepts/okf-maintain-skill.md) to update and validate concepts (guarded against silent timestamp rubber-stamping via `[OKF Drift Guard]`).
7. **CI Quality, Eval & Drift Gate**: Uses [OKF Lint Skill](/concepts/okf-lint-skill.md) and the offline golden eval suite (`node scripts/eval-okf.js --min-score 88`) to statically analyze files, guard retrieval/classifier quality, and block PRs on broken links or un-synced concept drift, verified continuously across `ubuntu-latest` and `windows-latest` on Node 20 and 22 via `.github/workflows/okf-test.yml`.
8. **Interactive Visualization**: Formulated by [OKF Visualize Skill](/concepts/okf-visualize-skill.md), allowing human-in-the-loop audit of the knowledge graph.
9. **Bundle Upgrader**: Automated migration of legacy bundles from v0.1 format to v0.2 using [OKF Upgrade Skill](/concepts/okf-upgrade-skill.md).
10. **Lifecycle Pruning & Garbage Collection**: Identifies, archives, or purges stale, deprecated, ghost, or orphaned concepts using [OKF Prune Skill](/concepts/okf-prune-skill.md).
11. **Skill Self-Improvement Feedback Loop**: Passively logs joinable CLI telemetry (`~/.okf/telemetry.jsonl` + non-destructive `~/.okf/warehouse/telemetry-archive.jsonl`) across `okf-query`, `okf-maintain`, and `okf-lint`, surfaces a 1-line anomaly nudge at pre-completion sync, runs retrospective session/telemetry analysis and auto-remediation via [OKF Learn Skill](/concepts/okf-learn-skill.md) (`okf-learn/scripts/learn.js`), and powers full-corpus efficacy scoring, offline golden evals (`npm run eval`), and bounded Pareto convergence via [OKF Efficacy & Convergence Engine](/concepts/okf-efficacy-engine.md) (`okf-learn/scripts/self-improve.js`).

# Purpose
By keeping documentation aligned with actual code state at commit/lifecycle boundaries, this workflow mitigates cold-starts for new agents or team members, enables token-efficient context retrieval, and completely eliminates documentation rot.
