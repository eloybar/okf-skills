---
name: okf-visualize
description: Generate and display an interactive Cytoscape.js HTML graph visualization for an OKF knowledge bundle. Use when the user asks to visualize, graph, view, or render an OKF bundle.
version: 1.10.0
---

# Visualizing OKF Bundles

Generate a self-contained interactive Cytoscape.js HTML visualization of an Open Knowledge Format (OKF) v0.2 bundle and share a clickable link to the rendered graph.

## Workflow

1. **Locate the OKF bundle.** Find the directory containing the OKF concepts (`index.md`, `log.md`, or markdown files with `type:` frontmatter).
   * **Done when**: You have the absolute path to the bundle directory.

2. **Run the visualization command.** Generate `viz.html` using the visualization script:
   * Run the command (resolving the path to this skill's folder):
     ```bash
     node <path-to-skill-directory>/scripts/visualize.js --bundle <absolute-path-to-bundle> --out <absolute-path-to-bundle>/viz.html [--no-open] [--help]
     ```
     *(If the user invokes `/okf-visualize --help`, run `visualize.js --help` and summarize the workflow without generating or copying files.)*
   * **Done when**: The command finishes successfully and `viz.html` exists inside the bundle directory.

3. **Copy to artifact directory (optional — artifact-based agent UIs only).**
   * If your host agent exposes a conversation artifact directory (e.g., `<appDataDir>/brain/<conversation-id>`), copy `viz.html` there so it previews cleanly in the UI:
     ```bash
     # POSIX / Bash:
     cp "<absolute-path-to-bundle>/viz.html" "<artifact-directory-path>/viz.html"
     ```
     ```powershell
     # Windows PowerShell:
     Copy-Item -Path "<absolute-path-to-bundle>/viz.html" -Destination "<artifact-directory-path>/viz.html"
     ```
   * Terminal/CLI environments without an artifact directory can skip directly to Step 4.
   * **Done when**: `viz.html` is copied to the artifact directory (when applicable).

4. **Share the interactive visualization.** Provide a clickable `file://` link to the artifact copy (if created) or directly to `<absolute-path-to-bundle>/viz.html`:
   * **Done when**: You output a clickable markdown link, e.g. `[Interactive Visualization](file:///<path-to-viz>/viz.html)`.

## OKF v0.2 Visualization Capabilities

- **Active Concept Filtering**: Automatically skips `archive/` directories created by `okf-prune` so only active concepts are graphed.
- **Lineage & Attested Computation Edges (§5.1, §6.2, §10.2)**: Extracts directed graph edges from inline markdown links as well as `.md` bundle references in `sources`, `computation`, `executor.resource`, and `attester.resource`.
- **Rich v0.2 Metadata Inspector (`viz.js`)**: Displays `status`, `stale_after` expiration warnings, derived `Trust Tier` (`unverified`, `machine-confirmed`, `human-reviewed`), `generated` actor/timestamp, `sources` (both shorthand string paths and structured objects with `author`, `usage_count`, `last_modified`, `usage_window`), and `Attested Computation` contracts (`runtime`, `parameters`, `computation`, `executor`, `attester`).

## Troubleshooting & Technical Implementation Notes

If you modify or update the visualization script at `scripts/visualize.js`, note these critical rules to prevent regressions:

- **Absolute Link Resolution**: OKF bundles use absolute links (starting with `/` like `[auth](/backend/auth.md)`). The link extractor resolves these relative to the bundle root (e.g. `path.join(bundleRootResolved, target)`) rather than ignoring them or throwing resolution errors.
- **Regex Replacement Safety**: When injecting CSS, JS, and JSON data into the HTML template, do NOT pass raw strings to `.replace()`. Because Markdown and JSON strings can contain backticks and dollar signs (which JavaScript interprets as special replacement patterns like `$&` or `$``), always use a function returning the replacement string:
  ```javascript
  template.replace('__BUNDLE_DATA__', () => JSON.stringify(graph));
  ```
