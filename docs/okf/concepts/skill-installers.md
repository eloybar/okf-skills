---
type: Utility
title: Skill Installer Scripts
description: Automated scripts to install, update, and remove agent skills across different CLI platforms.
resource: install.ps1
tags: [installation, deployment, powershell, bash]
generated:
  by: Antigravity/4.0
  at: 2026-12-22T16:37:07.665Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - install.sh
  - .gitattributes
  - scripts/test-parser.js
  - scripts/test-lifecycle.js
---

# Overview
The installer scripts, `install.ps1` (for Windows PowerShell) and `install.sh` (for macOS/Linux Bash, enforced with pure `LF` line endings via `.gitattributes`), automate the process of registering, updating, and removing the OKF skills globally on a developer's system.

# Supported Agents & Paths
The script detects and installs the skills to the configuration folders of all active LLM agent CLIs:
- **Google Antigravity / Gemini CLI**: `~/.gemini/config/skills`
- **Claude Code**: `~/.claude/skills`, plus any custom profile directories (`~/.claude-*/skills`) and `$CLAUDE_CONFIG_DIR/skills`
- **OpenAI Codex CLI**: `~/.codex/skills`, plus any custom profile directories (`~/.codex-*/skills`) and `$CODEX_HOME/skills`
- **Universal / General Agents**: `~/.agents/skills`

# Operations
- **Install/Update**: When invoked from a clean local `okf-skills` clone (verified via `okf/SKILL.md` and `okf-maintain/SKILL.md` so project `okf/` bundles are never mistaken for the skills repo), automatically syncs the clone to `origin/main` using `git fetch origin main` + `git reset --hard origin/main` (avoiding `git pull` divergent-branch / unrelated-history failures, isolating git stderr under PowerShell `$ErrorActionPreference = "Continue"`, and reloading `install.sh` / `install.ps1` when `HEAD` changes; skippable via `--no-sync` / `-NoSync` or automatically skipped when `--ref` / `-Ref` is pinned to a non-`main` ref). Supports pinned release refs and SHA-256 verification (`--ref <ref>` / `--sha256 <hex>` in `install.sh`, `-Ref <ref>` / `-Sha256 <hex>` in `install.ps1`, plus `OKF_SKILLS_REF`, `OKF_SKILLS_SHA256`, and `OKF_SKILLS_ARCHIVE_URL` env overrides), verifying archive digests before extraction and refusing unverified `git clone` fallbacks when a checksum is supplied. Copies the 7 consolidated skill directories (`okf/`, `okf-maintain/`, `okf-visualize/`, `okf-wayfinder/`, `okf-lint/`, `okf-query/`, and `okf-learn/`) directly to target directories, overwriting previous versions and removing legacy `okf-upgrade/`, `okf-prune/`, and stale nested `okf-skills/` directories. When piped non-interactively (`curl -fsSL .../install.sh | bash` or `[Console]::IsInputRedirected` in PowerShell), both installers default to `All` agents without blocking on `stdin`, and `install.sh` extracts `tar.gz` archives via `tar -xzf` (with `git clone` fallback when no checksum is specified, requiring no `unzip` binary).
- **Remove**: Deletes the skill folders recursively from the target paths.
