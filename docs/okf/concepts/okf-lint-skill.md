---
type: Skill
title: OKF Lint Skill
description: Statically analyzes the OKF bundle to verify conformance, link integrity, and concept drift.
resource: okf-lint/SKILL.md
tags: [linter, verification, quality-gate, CI-CD]
generated:
  by: Antigravity/4.0
  at: 2026-12-31T13:06:26.440Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - okf-lint/scripts/lint.js
  - okf-lint/scripts/lib/
---

# Overview
The `okf-lint` skill is a static analysis tool that guarantees documentation quality and prevents concept-code drift at the repository level in compliance with OKF Specification v0.2.

# Verification Steps
- **Script & Internal Modules**: Orchestrated by [`okf-lint/scripts/lint.js`](/okf-lint/scripts/lint.js) with internal modules under [`okf-lint/scripts/lib/`](/okf-lint/scripts/lib/) (`okf-core.js` + `core/` submodules synced from `scripts/lib/`, `link-parser.js` reusing `stripCodeFromBody`/`extractLinks`/`extractFootnoteRefs` from `okf-core.js` alongside reserved `archive/log-YYYY(-MM).md` recognition, and `steering-audit.js` for version checks and steering audits). Rotated log archives under `archive/log-YYYY(-MM).md` are validated for ISO 8601 `## YYYY-MM-DD` date headings without requiring concept YAML frontmatter or triggering drift.
- **Conformance & Lifecycle Validation**: Checks that every concept has parseable frontmatter, a valid `type`, and (if present) a valid lifecycle `status` (`draft | stable | deprecated`, §5.4).
- **Provenance & Footnote Attribution (§5.1, §7)**: Validates structured `sources` objects (`resource` required, `sources[].author` actor format without `agent:` prefix) and checks that any `sources[].id` defined for inline attribution is referenced by a matching `[^id]` footnote in the Markdown body (and vice versa).
- **Attested Computation Verification (§10)**: Validates `runtime`, `computation`, `executor`, and `attester` metadata on `Attested Computation` concepts, and warns if neither a frontmatter `computation` URI nor an inline `# Computation` section is provided (§10.3).
- **Link Integrity**: Checks that all internal markdown links (`[Label](/concepts/target.md)`) target files that exist. Strips fenced code blocks and inline code spans that wrap full markdown links while unwrapping backtick-formatted link labels (e.g. `` [`GatewayService/okf/`](...) ``) before bare-label checks.
- **Missing Local Resource Detection**: Warns when an active (non-deprecated) concept binds a local `resource:` or `sources:` file path that does not exist on disk (`Warning: Missing local resource`), catching deleted files or cross-branch drift immediately while decoding percent-encoded `file://` URIs (e.g. `%20`), stripping `#fragment`/`?query` suffixes, and ignoring non-path URI schemes such as `git:<sha>:<path>`.
- **Concept Drift (`--drift`)**: Compares the effective concept timestamp (the later of frontmatter `generated.at`/`timestamp` and, when the concept file is clean in the working tree, its Git commit timestamp via `getEffectiveConceptTime`, plus same-commit co-modification detection via `isCoModifiedInLatestCommit` so committing maintained concepts alongside bound files or directories never causes false post-commit drift) with the latest modification timestamp of associated `resource`, `sources` (string and object entries—identifying string or untitled object entries by their normalized `rawResource` path `Source '<path>'` rather than opaque array indices—and resolving concept-to-concept dependencies against their effective frontmatter timestamp via `getResourceEffectiveModifiedISO` to prevent sub-second `writeFileSync` skew), `computation`, `executor.resource`, and `attester.resource` paths (canonicalizing paths via memoized `canonicalPath` / `canonicalPathCache` (cleared by `resetGitCaches()`, wrapping `fs.realpathSync.native` so Windows 8.3 short paths such as `RUNNER~1` and macOS symlinks always match `git rev-parse --show-toplevel` without redundant per-concept kernel syscalls), checking both batched `git log -m --format=__OKF_COMMIT__%H|%aI --name-only` via `getRepoCommitTimeMap`—scoped to monorepo sub-package bundle roots via `resolveGitScope` and cached per `HEAD` commit SHA in compact `okf-gitlog-v2` `.md`-only co-modification JSON files in `os.tmpdir()`—and a single shared `git -c core.quotepath=false status --porcelain -uall` working-tree scan via `getRepoDirtySet` / `getRepoDirtyOrigEntries`, while exempting reserved bundle files `log.md`, `index.md`, and `viz.html` from triggering drift). Also emits a `[Drift Warning]` if any modified/added workspace code file is not bound to any concept, skips remote version checks when `OKF_INTERNAL_CALL=1`, and resolves `workspaceRoot` and `bundleRoot` from either `--bundle <path>` or a positional `<bundle-or-subpackage-path>` argument when invoked outside the target directory.
- **Freshness & Stale Concepts**: Validates the optional `stale_after` timestamp instant (§5.4). Emits a warning when the current date has surpassed the concept's `stale_after` date, flagging that the concept needs re-verification.
- **Agent Steering Notice Auditing**: Audits all present agent steering files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `GEMINI.md`) in the workspace root (ignoring fenced code blocks for path checks) for outdated steering templates (v1.10.0), missing Pre-Work Grounding Gates, Model-Tier Routing, or Pre-Completion Verification Gates, hardcoded per-user absolute skill paths (`C:/Users/<user>/...`, `/Users/<user>/...`, `/home/<user>/...`), or `node ~/` invocations on Windows, advising `--sync-steering` (after user approval).
- **Machine-Readable Output (`--json`)**: Emits structured JSON summary metrics for automated CI/CD pipelines and agent reasoning, and records passive execution telemetry (`durationMs`, `errorsCount`, `warningsCount`, `driftCount`, and `slow_exec`/`lint_error` anomalies) to `~/.okf/telemetry.jsonl` (`recordTelemetry`).
