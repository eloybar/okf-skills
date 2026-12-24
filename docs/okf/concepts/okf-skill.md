---
type: Skill
title: OKF Core Skill
description: Core skill that defines the structure and authoring guidelines of Open Knowledge Format (OKF) concept files.
resource: okf/SKILL.md
tags: [core, okf, documentation]
generated:
  by: Antigravity/4.0
  at: 2026-12-24T13:01:49.866Z
verified:
  - by: human:eloybar
    at: 2026-11-13T23:21:18Z
sources:
  - AGENTS.md
---

# Overview
The `okf` skill defines the Open Knowledge Format (OKF) rules for writing self-documenting codebases, directly implementing the [OKF Specification v0.2](/concepts/okf-specification.md). It serves as the single source of truth for how a concept is authored, linked, structured, and organized.

# Key Features
- **YAML Frontmatter**: Requires `type`, recommends `title`, `description`, `resource`, `tags`, `status`, `stale_after`, `generated`, `verified`, and `sources` (both shorthand string lists and structured provenance objects).
- **Bundle Directory**: In this repository, it is located at `/docs/okf`.
- **Cross-linking & Anti-Regression Checklists**: Uses bundle-relative absolute paths to form an untyped concept dependency graph, defines conventional body headings (`# Schema`, `# Examples`, `# Computation`, and `# Guardrails & Anti-Regression Checklist` for embedding lessons learned directly inside source-bound `Playbook`/`Subsystem` concepts), emphasizes **Signal over Summary** (capturing non-obvious traps, invariants, and contracts rather than restating code), and keeps `log.md` focused on engineering changes and rationale rather than routine mechanical upkeep.
- **Directory Organization**: Outlines how to transition from a flat layout to a nested directory structure as the concept count scales (>= 10 concepts).
- **Steering Notice (v1.10.0)**: Sets up agent steering files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `GEMINI.md`) via `okf-maintain --sync-steering` (after user approval on existing committed files; rendered by `buildSteeringDirectivesBlock` in [OKF Maintain Skill](/concepts/okf-maintain-skill.md)): conditional `--drift` (skip on pure read-only Q&A; run before planning, editing, or live troubleshooting/ops), Pre-Work Grounding Gate (with Model-Tier Routing), and 3-step Pre-Completion Verification Gate covering code edits, live device/server ops, and durable findings (exempting outdated steering notices awaiting user approval for `--sync-steering`).
