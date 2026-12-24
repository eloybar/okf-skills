---
type: Skill
title: OKF Upgrade Skill
description: Automatically upgrades an OKF concept bundle from v0.1 to v0.2 specification.
resource: okf-maintain/scripts/upgrade.js
tags: [upgrade, migration, automation]
status: stable
generated:
  by: Antigravity/4.0
  at: 2026-12-24T13:16:59.571Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - okf-maintain/SKILL.md
  - okf-maintain/scripts/maintain.js
  - okf-maintain/scripts/lib/skill-updater.js
  - okf-maintain/scripts/lib/log-normalizer.js
---

# Overview
Consolidated into [OKF Maintain Skill](/concepts/okf-maintain-skill.md) (`node okf-maintain/scripts/maintain.js --upgrade` or `node okf-maintain/scripts/upgrade.js`), the OKF Upgrade engine automates the migration of legacy OKF bundles to the v0.2 specification (using [`okf-maintain/scripts/lib/log-normalizer.js`](/okf-maintain/scripts/lib/log-normalizer.js)), upgrading metadata formats, actor identifiers, and provenance citations while preserving existing v0.2 fields, and synchronizes installed OKF skills across all agent environments (`--skills`, via [`okf-maintain/scripts/lib/skill-updater.js`](/okf-maintain/scripts/lib/skill-updater.js)).

# Key Functions
- Converts legacy `timestamp` keys into structured `generated: { by, at }` properties (defaulting `generated.by` to `process:okf-upgrade` unless `--user <id>` is explicitly passed, prefixing bare IDs with `human:`) and normalizes actor strings (stripping prohibited `agent:` prefixes in `generated.by`, `verified.by`, `executor.by`, `attester.by`, and `sources[].author` per §5.1, §7).
- Migrates inline body `# Citations` lists to frontmatter `sources` lists while preserving both v0.2 shorthand string sources and structured source objects (`id`, `resource`, `title`, `author`, `usage_count`, `last_modified`), automatically splits comma-separated local `resource:` paths into primary `resource` (first existing path) + `sources` (remaining existing paths without duplicating `resource` or adding non-existent paths), and unwraps backtick-formatted link labels when auto-fixing bare links.
- Enforces `okf_version: "0.2"` on root `index.md` while stripping legacy frontmatter keys (`type`, `title`, `description`, `generated`) per §12, normalizes both `## YYYY-MM-DD` and bullet-dated (`- **YYYY-MM-DD** — ...`) `log.md` entries to `## YYYY-MM-DD` sections, and preserves native CRLF/LF line endings across all files.
- Supports custom and sub-package bundle paths via `--bundle <path>` or a positional `<bundle-or-subpackage-path>` argument, skips archived concepts under `archive/`, triggers post-migration lint validation, and provides multi-agent skill self-updating (`--skills` / `--self` / `--all`) across Google Antigravity (`~/.gemini/config/skills`), Claude Code profiles (`~/.claude/skills`, `~/.claude-*/skills`, `$CLAUDE_CONFIG_DIR/skills`), OpenAI Codex profiles (`~/.codex/skills`, `~/.codex-*/skills`, `$CODEX_HOME/skills`), and universal `.agents/skills` (while fast-forwarding or resetting a clean `~/okf-skills` clone to `origin/main` when present, and automatically removing legacy `okf-prune`, `okf-upgrade`, and stale nested `<agent>/skills/okf-skills` directories).
