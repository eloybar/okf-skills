---
name: okf-query
description: Scan the OKF knowledge bundle to retrieve and inject relevant architectural and business context matching specific files or search queries.
version: 1.8.2
---

# `okf-query` Workflow

Retrieve matching OKF v0.2 concepts to inject architectural contracts, provenance, and trust signals directly into agent prompts.

## Usage

```bash
# Retrieve concept matching a specific codebase resource, source, or attested computation file
# Retrieve concept(s) matching one or more codebase resources, sources, or attested computation files (comma-separated or repeated --file)
node okf-query/scripts/query.js --file install.ps1 [--bundle <path>]
node okf-query/scripts/query.js --file admin.html,api.js,src/routes/items.js [--bundle <path>]

# Search all concepts by tags, provenance metadata, runtime, or text keywords
node okf-query/scripts/query.js --search "maintenance" [--bundle <path>] [--budget <bytes>] [--full]

# Show CLI usage and options (or when invoked as /okf-query --help)
node okf-query/scripts/query.js --help
```

## Steps

1. **Locate the Bundle**
   - Locate the OKF bundle root directory at `/docs/okf` or `/okf` (or via `--bundle <path>`), skipping `archive/` directories so only active concepts are injected.

2. **Match by File Path (`--file <path>`)**
   - Take a file path as input and resolve it relative to the workspace root.
   - Scan all active concept files and inspect all OKF v0.2 §6.2 path-valued fields: `resource`, `sources` (both shorthand string arrays and `{ id, resource, title, ... }` objects), `computation`, `executor.resource`, and `attester.resource`.
   - **Tier 1 (Direct / Enclosing Match):** Select any concept whose bound path matches the queried file or an enclosing parent directory, ranking primary resource bindings (`resource`, `computation`, `executor.resource`, `attester.resource`) ahead of secondary `sources` mentions. If the queried path does not exist on disk at that exact relative path, fall back to suffix and basename matching against bound resources before attempting directory matching.
   - **Tier 2 (Subsystem / Directory Match):** If no Tier 1 match exists, select concepts that document sibling files in the same module/directory.
   - If no concept is found, output actionable guidance suggesting search keywords or the catalog index.

3. **Match by Text Search (`--search <query>`)**
   - Scan concept `title`, `aliases`, `description`, `type`, `runtime`, `tags`, `resource`, `sources` (`id`, `resource`, `title`, `author`), `computation`, `executor.resource`, `attester.resource`, and markdown body text, combining exact/header boosts with Okapi BM25 IDF-weighted ranking and Porter-lite morphological stemming (`stemToken`) for large-bundle recall.

4. **Consolidated Output**
   - Output selected concepts formatted as an `=== OKF CONTEXT BLOCK ===` including `Type`, `Description`, `Resource`, `Runtime`/`Computation` (for `Attested Computation`), `Tags`, `Status`, `Stale After`, derived `Trust Tier` (`unverified`, `machine-confirmed`, or `human-reviewed` per §5.3), and body content.
   - Default output is dynamically budgeted to `9,200` UTF-8 bytes (`--budget <bytes>` / `OKF_QUERY_MAX_BYTES` to override, or `--full` for unabridged output) so multi-concept results fit cleanly inside agent CLI tool output limits without middle-truncation while preserving matched concept pointers and ranked `--search` matching sections.
