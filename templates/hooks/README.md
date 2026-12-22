# Optional Deterministic OKF Enforcement Hooks

`AGENTS.md` provides **advisory** steering for coding agents. When your team wants **deterministic** enforcement—so commits and agent turns cannot silently skip Pre-Work grounding or Pre-Completion drift checks—install the ready-made hook templates in this directory.

## Quick Install (One Command)

Use `okf-maintain --install-hooks` to install or preview hooks non-destructively (preserving unrelated settings and custom hooks):

```bash
node okf-maintain/scripts/maintain.js --install-hooks                        # Install git, claude, and antigravity (project scope)
node okf-maintain/scripts/maintain.js --install-hooks git,claude --check     # Preview without modifying files
node okf-maintain/scripts/maintain.js --install-hooks claude,antigravity --scope user  # Install user-global configs
```

Re-running `--install-hooks` is idempotent. Existing non-OKF `.githooks/pre-commit` scripts or custom `core.hooksPath` values are skipped unless `--force` is passed.

## 1. Git Pre-Commit Drift Gate (`pre-commit`)

Blocks `git commit` whenever `okf-lint --drift` reports conformance errors, concept drift, or unmapped modified code files. Automatically discovers `okf-lint` from the repo or global agent skill directories (`~/.agents/skills`, `~/.gemini/config/skills`, `~/.claude/skills`, `~/.codex/skills`).

### Manual Setup
```bash
mkdir -p .githooks
cp templates/hooks/pre-commit .githooks/pre-commit
chmod +x .githooks/pre-commit
git config core.hooksPath .githooks
```

Emergency one-off bypass (e.g. WIP commit on a private branch):
```bash
OKF_SKIP_PRECOMMIT=1 git commit -m "wip: checkpoint"
```

## 2. Claude Code Native Hooks (`claude-settings.hooks.json`)

Merge the `"hooks"` block from `templates/hooks/claude-settings.hooks.json` into `.claude/settings.json` (project-scoped) or `~/.claude/settings.json` (user-scoped):

- **`PreToolUse` (`Edit|Write`)**: Automatically runs `okf-query --file <target>` and injects matching OKF concepts before the agent edits a file.
- **`Stop`**: Runs `okf-lint --drift --json` before finishing a turn and blocks completion (`exit 2`) if drift or conformance errors remain, followed by a non-blocking `okf-learn --index-corpus --quiet` call that keeps `~/.okf/warehouse/corpus-index.json` up to date.

## 3. Antigravity Native Hooks (`antigravity-hooks.json`)

Merge the `"okf-enforcement"` key from `templates/hooks/antigravity-hooks.json` into `.agents/hooks.json` (project-scoped) or `~/.gemini/config/hooks.json` (user-scoped):

- **`PreToolUse` (`edit_file|write_file`)**: Grouped matcher reading `toolCall.args.Path` + `cwd`, running `okf-query --file <target>` and returning valid Antigravity JSON (`{}` or `{"decision": "allow", "reason": "..."}`).
- **`Stop`**: Flat handler list that checks `!continuationActive`, runs `okf-lint --drift --json` in `cwd`, and returns `{"decision": "continue", "reason": "..."}` when errors or drift warnings remain, followed by a non-blocking `okf-learn --index-corpus --quiet` handler returning `{}`.

## 4. Pairing with the `okf-maintain` Drift Guard

Together with `okf-maintain`'s built-in `[OKF Drift Guard]`, these hooks close the rubber-stamp loophole end-to-end:
1. Code edits trigger drift warnings in `okf-lint --drift`.
2. `okf-maintain` refuses to silently bump `generated.at` unless the concept's prose/frontmatter was edited—or the author explicitly passes `--ack-no-doc-change [--ack-reason "<why>"]`.
3. The `pre-commit` / `Stop` hook blocks committing or completing until drift is legitimately resolved.
