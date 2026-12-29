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

  - **`--scope user` & `$CLAUDE_CONFIG_DIR`**: When `CLAUDE_CONFIG_DIR` is set, `--install-hooks claude --scope user` writes to `$CLAUDE_CONFIG_DIR/settings.json` instead of `~/.claude/settings.json`, and all hook commands check `$CLAUDE_CONFIG_DIR/skills` before `~/.claude/skills` and `~/.agents/skills`.
- **`SessionStart`**: Runs `okf-maintain/scripts/lib/hook-session-start.js` (`--runtime claude`) once on session startup — completely silent when no OKF bundle exists or everything is current; emits a single `[OKF Setup Drift]` line when steering, project hooks (skipping already-installed user-global hooks), or legacy v0.1 metadata need `okf-maintain --bootstrap`.
- **`PreToolUse` (`Edit|Write`)**: Automatically runs `okf-query --file <target>` (using `cwd` from hook payload) and injects matching OKF concepts before the agent edits a file.
- **`Stop`**: Delegates to `okf-maintain/scripts/lib/hook-stop-gate.js` (`--runtime claude`): guards `stop_hook_active` to avoid infinite loops, resolves the closest ancestor OKF bundle, blocks via structured JSON (`{"decision":"block","reason":"..."}` with `exit 0`) on real errors/drift/unmapped warnings (exempting outdated steering notices awaiting user approval), and nudges if interactive/mutating operational commands (`ssh`, `kubectl`, `docker exec`, `systemctl restart`, etc.), `>=2` read-only inspection calls (`journalctl`, `docker logs|ps|inspect|stats`, `systemctl status|show`), or `>=4` non-OKF shell calls ran without updating the bundle (skipping backgrounded `run_in_background` / `IsDaemon` commands). Followed by a non-blocking `okf-learn --index-corpus --quiet` call that keeps `~/.okf/warehouse/corpus-index.json` up to date.

## 3. Antigravity Native Hooks (`antigravity-hooks.json`)

Merge the `"okf-enforcement"` key from `templates/hooks/antigravity-hooks.json` into `.agents/hooks.json` (project-scoped) or `~/.gemini/config/hooks.json` (user-scoped):

- **`SessionStart`**: Flat handler running `okf-maintain/scripts/lib/hook-session-start.js` (`--runtime antigravity`) across `workspacePaths` / `cwd` — returns `{}` when clean or no OKF bundle exists, or injects a single `systemMessage` listing setup drift and recommending `okf-maintain --bootstrap`.
- **`PreToolUse` (`edit_file|write_file`)**: Grouped matcher reading `toolCall.args.Path` + `cwd`, running `okf-query --file <target>` and returning valid Antigravity JSON (`{}` or `{"decision": "allow", "reason": "..."}`).
- **`Stop`**: Flat handler list delegating to `okf-maintain/scripts/lib/hook-stop-gate.js` (`--runtime antigravity`): guards `continuationActive`, resolves the closest ancestor OKF bundle, exempts outdated steering notices, checks non-file-edit operational/troubleshooting shell calls via `transcriptPath`, and returns `{"decision": "continue", "reason": "..."}` when action is needed, followed by a non-blocking `okf-learn --index-corpus --quiet` handler returning `{}`.

## 4. Pairing with the `okf-maintain` Drift Guard

Together with `okf-maintain`'s built-in `[OKF Drift Guard]`, these hooks close the rubber-stamp loophole end-to-end:
1. Code edits trigger drift warnings in `okf-lint --drift`.
2. `okf-maintain` refuses to silently bump `generated.at` unless the concept's prose/frontmatter was edited—or the author explicitly passes `--ack-no-doc-change [--ack-reason "<why>"]`.
3. The `pre-commit` / `Stop` hook blocks committing or completing until drift is legitimately resolved (while exempting outdated steering notices that require user approval for `--sync-steering`).
