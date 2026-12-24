# Agent Steering & Knowledge Guidelines

Welcome! This codebase is designed as a **self-documenting repository** powered by the **Open Knowledge Format (OKF)**.

## 📂 Knowledge Bundle / OKF
Architecture, contracts and procedures for this repository are documented in the OKF bundle at `docs/okf/` (start at `docs/okf/index.md`). Run OKF tools from the repo root. If nested or additional workspace bundles exist, update every bundle affected by your work (using the closest parent `okf/`). Skip `--drift` on pure read-only Q&A; before planning, editing code, or starting live troubleshooting/ops, run `node okf-lint/scripts/lint.js --drift` (and `node okf-maintain/scripts/maintain.js` only if drift is reported).

## ⚡ Pre-Work Grounding Gate (MANDATORY)
Before answering questions about the system, planning, troubleshooting, or editing:
1. **Search:** `node okf-query/scripts/query.js --search <keywords>` (or read `docs/okf/index.md`).
2. **Per-file context:** `node okf-query/scripts/query.js --file <path[,path2,...]>` before analyzing or editing files (batch multiple paths in one comma-separated call); if nothing matches, search by module name.
3. **Cite** the concept(s) you used, or state "OKF Check: no matching concept for <topic>".
4. **Model-Tier Routing:** use the model's **High** setting for bootstrapping, architecture discovery and planning; switch to **Medium** once the plan is approved, for implementation and upkeep.

## ⚡ Pre-Completion Verification Gate (MANDATORY)
Before reporting work complete after changing code, performing live troubleshooting/device/server operations, or uncovering durable findings (even when 0 local repo files were edited):
1. **Semantic Concept & Source Binding Upkeep:** update affected concepts, or create one, when you change a schema, component, API, configuration, build/deploy step, or live device/server state, or diagnose a root cause, workaround, or durable constraint. Bind new or changed source files in the concept's `resource:`/`sources:` frontmatter, and add a dated line to `docs/okf/log.md` (for every affected bundle).
2. **Maintain:** `node okf-maintain/scripts/maintain.js` (refreshes edited concept timestamps, the `## Not yet specified` frontier, and `log.md`; pass `--viz` to rebuild `viz.html`).
3. **Lint:** `node okf-lint/scripts/lint.js --drift`. It must report 0 errors and 0 warnings, except outdated steering notices awaiting user approval for `--sync-steering` (use `;` rather than `&&` when chaining commands in Windows PowerShell).

<!-- okf-steering-version: 1.10.0 -->

