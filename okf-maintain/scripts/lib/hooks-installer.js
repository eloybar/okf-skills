'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SUPPORTED_HOOK_TARGETS = ['git', 'claude', 'antigravity'];
const GIT_HOOK_SIGNATURE = '# OKF Deterministic Pre-Commit Drift Gate';

const PRE_COMMIT_TEMPLATE = [
  '#!/usr/bin/env sh',
  '# OKF Deterministic Pre-Commit Drift Gate',
  '# Install:',
  '#   mkdir -p .githooks && cp templates/hooks/pre-commit .githooks/pre-commit',
  '#   chmod +x .githooks/pre-commit',
  '#   git config core.hooksPath .githooks',
  '# Bypass once (emergency only): OKF_SKIP_PRECOMMIT=1 git commit ...',
  '',
  'set -e',
  '',
  'if [ "${OKF_SKIP_PRECOMMIT:-0}" = "1" ]; then',
  '  exit 0',
  'fi',
  '',
  '# Only run if this repo has an OKF bundle',
  'if [ ! -d "docs/okf" ] && [ ! -d "okf" ]; then',
  '  exit 0',
  'fi',
  '',
  '# Locate okf-lint/scripts/lint.js (repo-local first, then standard agent skill dirs)',
  'LINT_SCRIPT=""',
  'for candidate in \\',
  '  "okf-lint/scripts/lint.js" \\',
  '  ".agents/skills/okf-lint/scripts/lint.js" \\',
  '  "${CLAUDE_CONFIG_DIR:+$CLAUDE_CONFIG_DIR/skills/okf-lint/scripts/lint.js}" \\',
  '  "$HOME/.agents/skills/okf-lint/scripts/lint.js" \\',
  '  "$HOME/.gemini/config/skills/okf-lint/scripts/lint.js" \\',
  '  "$HOME/.claude/skills/okf-lint/scripts/lint.js" \\',
  '  "$HOME/.codex/skills/okf-lint/scripts/lint.js"; do',
  '  if [ -n "$candidate" ] && [ -f "$candidate" ]; then',
  '    LINT_SCRIPT="$candidate"',
  '    break',
  '  fi',
  'done',
  '',
  'if [ -z "$LINT_SCRIPT" ]; then',
  '  echo "[OKF pre-commit] okf-lint not found; skipping OKF drift check." >&2',
  '  exit 0',
  'fi',
  '',
  '# Run OKF lint with --drift --json and block commit on errors OR drift/unmapped warnings (exempting outdated steering notices)',
  'node -e \'',
  'const { execFileSync } = require("child_process");',
  'const lintScript = process.argv[1];',
  'let raw = "";',
  'let exitCode = 0;',
  'try {',
  '  raw = execFileSync(process.execPath, [lintScript, "--drift", "--json"], { encoding: "utf8" });',
  '} catch (err) {',
  '  exitCode = typeof err.status === "number" ? err.status : 1;',
  '  raw = (err.stdout || "").toString();',
  '}',
  'let report = null;',
  'try { report = JSON.parse(raw); } catch (e) {}',
  'if (exitCode !== 0 || !report) {',
  '  console.error("❌ [OKF pre-commit] OKF conformance errors detected. Run: node " + lintScript + " --drift");',
  '  if (report && Array.isArray(report.errors)) {',
  '    report.errors.forEach(e => console.error("  - " + e));',
  '  }',
  '  process.exit(1);',
  '}',
  'const actionableWarnings = Array.isArray(report.warnings) ? report.warnings.filter(w => !/Warning:\\s*Steering notice\\b/i.test(String(w))) : [];',
  'if (actionableWarnings.length > 0) {',
  '  console.error("❌ [OKF pre-commit] Concept drift or unmapped modified files detected (" + actionableWarnings.length + " warning(s)):");',
  '  actionableWarnings.forEach(w => console.error("  - " + w));',
  '  console.error("Update the affected OKF concept(s) and run okf-maintain (or pass --ack-no-doc-change if no doc change is needed).");',
  '  console.error("Emergency bypass: OKF_SKIP_PRECOMMIT=1 git commit ...");',
  '  process.exit(1);',
  '}',
  'console.log("✓ [OKF pre-commit] 0 errors, 0 drift warnings.");',
  '\' "$LINT_SCRIPT"',
  ''
].join('\n');

const CLAUDE_HOOKS_TEMPLATE = {
  hooks: {
    SessionStart: [
      {
        hooks: [
          {
            type: 'command',
            command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\');const raw=fs.readFileSync(0,\'utf8\');let cwd=process.cwd();try{const j=JSON.parse(raw);if(j.cwd)cwd=j.cwd;}catch(e){}const s=[path.join(cwd,\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),process.env.CLAUDE_CONFIG_DIR&&path.join(process.env.CLAUDE_CONFIG_DIR,\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(os.homedir(),\'.claude\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\')].filter(Boolean).find(f=>fs.existsSync(f));if(!s)process.exit(0);require(s).runSessionStartCli(\'claude\',raw);"'
          }
        ]
      }
    ],
    PreToolUse: [
      {
        matcher: 'Edit|Write',
        hooks: [
          {
            type: 'command',
            command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\'),{execFileSync}=require(\'child_process\');const raw=fs.readFileSync(0,\'utf8\');let p=\'\',cwd=process.cwd();try{const j=JSON.parse(raw);p=(j.tool_input&&(j.tool_input.file_path||j.tool_input.path))||\'\';if(j.cwd)cwd=j.cwd;}catch(e){}const r=p?path.relative(cwd,path.resolve(cwd,p)):\'\';if(!p||r===\'..\'||r.startsWith(\'..\'+path.sep)||path.isAbsolute(r)||/[\\\\/](?:docs[\\\\/])?okf[\\\\/]/.test(p))process.exit(0);const q=[path.join(cwd,\'okf-query\',\'scripts\',\'query.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-query\',\'scripts\',\'query.js\'),process.env.CLAUDE_CONFIG_DIR&&path.join(process.env.CLAUDE_CONFIG_DIR,\'skills\',\'okf-query\',\'scripts\',\'query.js\'),path.join(os.homedir(),\'.claude\',\'skills\',\'okf-query\',\'scripts\',\'query.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-query\',\'scripts\',\'query.js\')].filter(Boolean).find(f=>fs.existsSync(f));if(!q)process.exit(0);try{const out=execFileSync(process.execPath,[q,\'--file\',p],{cwd,encoding:\'utf8\'});if(out&&out.includes(\'OKF CONTEXT BLOCK\'))process.stdout.write(out);}catch(e){}"'
          }
        ]
      }
    ],
    Stop: [
      {
        hooks: [
          {
            type: 'command',
            command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\');const raw=fs.readFileSync(0,\'utf8\');let cwd=process.cwd();try{const j=JSON.parse(raw);if(j.cwd)cwd=j.cwd;}catch(e){}const g=[path.join(cwd,\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),process.env.CLAUDE_CONFIG_DIR&&path.join(process.env.CLAUDE_CONFIG_DIR,\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(os.homedir(),\'.claude\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\')].filter(Boolean).find(f=>fs.existsSync(f));if(!g)process.exit(0);require(g).runStopGateCli(\'claude\',raw);"'
          },
          {
            type: 'command',
            command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\'),{execFileSync}=require(\'child_process\');const lr=[\'okf-learn/scripts/learn.js\',\'.agents/skills/okf-learn/scripts/learn.js\',process.env.CLAUDE_CONFIG_DIR&&path.join(process.env.CLAUDE_CONFIG_DIR,\'skills\',\'okf-learn\',\'scripts\',\'learn.js\'),path.join(os.homedir(),\'.claude\',\'skills\',\'okf-learn\',\'scripts\',\'learn.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-learn\',\'scripts\',\'learn.js\')].filter(Boolean).find(f=>fs.existsSync(f));if(!lr)process.exit(0);try{execFileSync(process.execPath,[lr,\'--index-corpus\',\'--quiet\'],{stdio:\'ignore\',timeout:8000});}catch(e){}process.exit(0);"'
          }
        ]
      }
    ]
  }
};

const ANTIGRAVITY_HOOKS_TEMPLATE = {
  'okf-enforcement': {
    SessionStart: [
      {
        type: 'command',
        command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\');const raw=fs.readFileSync(0,\'utf8\');let cwd=process.cwd();try{const j=JSON.parse(raw);if(j.cwd)cwd=j.cwd;else if(Array.isArray(j.workspacePaths)&&j.workspacePaths[0])cwd=j.workspacePaths[0];}catch(e){}const s=[path.join(cwd,\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(os.homedir(),\'.gemini\',\'config\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-session-start.js\')].find(f=>fs.existsSync(f));if(!s){process.stdout.write(\'{}\');process.exit(0);}require(s).runSessionStartCli(\'antigravity\',raw);"'
      }
    ],
    PreToolUse: [
      {
        matcher: 'edit_file|write_file',
        hooks: [
          {
            type: 'command',
            command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\'),{execFileSync}=require(\'child_process\');const raw=fs.readFileSync(0,\'utf8\');let p=\'\',cwd=process.cwd();try{const j=JSON.parse(raw);p=(j.toolCall&&j.toolCall.args&&(j.toolCall.args.Path||j.toolCall.args.path))||\'\';if(j.cwd)cwd=j.cwd;}catch(e){}const r=p?path.relative(cwd,path.resolve(cwd,p)):\'\';if(!p||r===\'..\'||r.startsWith(\'..\'+path.sep)||path.isAbsolute(r)||/[\\\\/](?:docs[\\\\/])?okf[\\\\/]/.test(p)){process.stdout.write(\'{}\');process.exit(0);}const q=[path.join(cwd,\'okf-query\',\'scripts\',\'query.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-query\',\'scripts\',\'query.js\'),path.join(os.homedir(),\'.gemini\',\'config\',\'skills\',\'okf-query\',\'scripts\',\'query.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-query\',\'scripts\',\'query.js\')].find(f=>fs.existsSync(f));if(!q){process.stdout.write(\'{}\');process.exit(0);}try{const out=execFileSync(process.execPath,[q,\'--file\',p],{cwd,encoding:\'utf8\'});if(out&&out.includes(\'OKF CONTEXT BLOCK\')){process.stdout.write(JSON.stringify({decision:\'allow\',reason:out.trim()}));process.exit(0);}}catch(e){}process.stdout.write(\'{}\');"'
          }
        ]
      }
    ],
    Stop: [
      {
        type: 'command',
        command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\');const raw=fs.readFileSync(0,\'utf8\');let cwd=process.cwd();try{const j=JSON.parse(raw);if(j.cwd)cwd=j.cwd;}catch(e){}const g=[path.join(cwd,\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(os.homedir(),\'.gemini\',\'config\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-maintain\',\'scripts\',\'lib\',\'hook-stop-gate.js\')].find(f=>fs.existsSync(f));if(!g){process.stdout.write(\'{}\');process.exit(0);}require(g).runStopGateCli(\'antigravity\',raw);"'
      },
      {
        type: 'command',
        command: 'node -e "const fs=require(\'fs\'),os=require(\'os\'),path=require(\'path\'),{execFileSync}=require(\'child_process\');const raw=fs.readFileSync(0,\'utf8\');let cwd=process.cwd();try{const j=JSON.parse(raw);if(j.cwd)cwd=j.cwd;}catch(e){}const lr=[path.join(cwd,\'okf-learn\',\'scripts\',\'learn.js\'),path.join(cwd,\'.agents\',\'skills\',\'okf-learn\',\'scripts\',\'learn.js\'),path.join(os.homedir(),\'.gemini\',\'config\',\'skills\',\'okf-learn\',\'scripts\',\'learn.js\'),path.join(os.homedir(),\'.agents\',\'skills\',\'okf-learn\',\'scripts\',\'learn.js\')].find(f=>fs.existsSync(f));if(!lr){process.stdout.write(\'{}\');process.exit(0);}try{execFileSync(process.execPath,[lr,\'--index-corpus\',\'--quiet\'],{cwd,stdio:\'ignore\',timeout:8000});}catch(e){}process.stdout.write(\'{}\');"'
      }
    ]
  }
};

function parseHookTargets(rawArgs) {
  if (!rawArgs || (Array.isArray(rawArgs) && rawArgs.length === 0)) {
    return [...SUPPORTED_HOOK_TARGETS];
  }
  const items = Array.isArray(rawArgs) ? rawArgs : [String(rawArgs)];
  const tokens = items
    .flatMap(s => String(s || '').split(','))
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return [...SUPPORTED_HOOK_TARGETS];

  const selected = new Set();
  for (const tok of tokens) {
    if (tok === 'all') {
      for (const t of SUPPORTED_HOOK_TARGETS) selected.add(t);
    } else if (SUPPORTED_HOOK_TARGETS.includes(tok)) {
      selected.add(tok);
    } else {
      throw new Error(`Unknown hook target '${tok}'. Supported targets: ${SUPPORTED_HOOK_TARGETS.join(', ')}, all.`);
    }
  }
  return Array.from(selected);
}

function isOkfCommand(cmd) {
  if (typeof cmd !== 'string') return false;
  return (
    cmd.includes('okf-query/scripts/query.js') ||
    cmd.includes("'okf-query','scripts','query.js'") ||
    cmd.includes('[OKF Stop Gate]') ||
    cmd.includes('hook-stop-gate.js') ||
    cmd.includes('hook-session-start.js') ||
    cmd.includes('okf-learn/scripts/learn.js') ||
    cmd.includes("'okf-learn','scripts','learn.js'")
  );
}

function isOkfHookGroup(group) {
  if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) return false;
  return group.hooks.some(h => h && isOkfCommand(h.command));
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function readExistingJsonObject(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Root JSON value must be an object.');
    }
    return parsed;
  } catch (err) {
    throw new Error(`Refusing to modify malformed JSON at ${filePath}: ${err.message}`);
  }
}

function installGitHook({ workspaceRoot, checkOnly = false, force = false }) {
  const hooksDir = path.join(workspaceRoot, '.githooks');
  const destPath = path.join(hooksDir, 'pre-commit');
  const existed = fs.existsSync(destPath);
  let status = 'installed';
  let warning = null;
  let reason = null;
  let gitHooksPathConfigured = false;
  let hooksPathSkipped = null;

  if (existed) {
    const current = fs.readFileSync(destPath, 'utf8');
    if (current === PRE_COMMIT_TEMPLATE) {
      status = 'unchanged';
    } else if (!current.includes(GIT_HOOK_SIGNATURE) && !force) {
      return {
        target: 'git',
        status: 'skipped_custom',
        path: destPath,
        gitHooksPathConfigured: false,
        hooksPathSkipped: null,
        reason: 'Existing .githooks/pre-commit appears custom (missing OKF signature). Re-run with --force to replace.'
      };
    } else {
      status = checkOnly ? 'would_update' : 'updated';
    }
  } else {
    status = checkOnly ? 'would_install' : 'installed';
  }

  if (!checkOnly && (status === 'installed' || status === 'updated')) {
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(destPath, PRE_COMMIT_TEMPLATE, 'utf8');
    try {
      fs.chmodSync(destPath, 0o755);
    } catch (e) {}
  }

  let insideGit = false;
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    insideGit = out === 'true';
  } catch (e) {}

  if (insideGit) {
    let existingHooksPath = '';
    try {
      existingHooksPath = execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch (e) {}

    if (existingHooksPath === '.githooks') {
      gitHooksPathConfigured = true;
    } else if (!existingHooksPath || force) {
      if (!checkOnly) {
        execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
          cwd: workspaceRoot,
          stdio: ['ignore', 'ignore', 'ignore']
        });
      }
      gitHooksPathConfigured = !checkOnly;
    } else {
      hooksPathSkipped = existingHooksPath;
      warning = `Existing git core.hooksPath is '${existingHooksPath}'. Kept unchanged (re-run with --force to switch to '.githooks').`;
    }
  } else {
    warning = 'Not inside a Git work tree; wrote .githooks/pre-commit without setting core.hooksPath.';
  }

  return {
    target: 'git',
    status,
    path: destPath,
    gitHooksPathConfigured,
    hooksPathSkipped,
    warning,
    reason
  };
}

function mergeClaudeSettingsHooks(existingObj, templateObj = CLAUDE_HOOKS_TEMPLATE) {
  const base = (existingObj && typeof existingObj === 'object' && !Array.isArray(existingObj))
    ? JSON.parse(JSON.stringify(existingObj))
    : {};
  const hadHooks = Boolean(base.hooks && typeof base.hooks === 'object' && !Array.isArray(base.hooks));
  if (!hadHooks) base.hooks = {};

  const tplHooks = (templateObj && templateObj.hooks) ? templateObj.hooks : {};
  let changed = false;
  let hadAnyExistingOkf = false;

  for (const eventName of ['SessionStart', 'PreToolUse', 'Stop']) {
    const desiredGroups = Array.isArray(tplHooks[eventName]) ? tplHooks[eventName] : [];
    const currentGroups = Array.isArray(base.hooks[eventName]) ? base.hooks[eventName] : [];
    const nextGroups = [...currentGroups];

    for (const desired of desiredGroups) {
      const existingIdx = nextGroups.findIndex(g => isOkfHookGroup(g));
      if (existingIdx !== -1) {
        hadAnyExistingOkf = true;
        if (!deepEqual(nextGroups[existingIdx], desired)) {
          nextGroups[existingIdx] = JSON.parse(JSON.stringify(desired));
          changed = true;
        }
      } else {
        nextGroups.push(JSON.parse(JSON.stringify(desired)));
        changed = true;
      }
    }

    base.hooks[eventName] = nextGroups;
  }

  const action = !changed ? 'unchanged' : (hadAnyExistingOkf ? 'updated' : 'installed');
  return { merged: base, changed, action };
}

function installClaudeHooks({ workspaceRoot, scope = 'project', homeDir = os.homedir(), claudeConfigDir = null, checkOnly = false }) {
  const destPath = scope === 'user'
    ? path.join(claudeConfigDir ? path.resolve(claudeConfigDir) : path.join(homeDir, '.claude'), 'settings.json')
    : path.join(workspaceRoot, '.claude', 'settings.json');
  const existing = readExistingJsonObject(destPath);
  const { merged, changed, action } = mergeClaudeSettingsHooks(existing, CLAUDE_HOOKS_TEMPLATE);

  let status = action;
  if (checkOnly && changed) {
    status = action === 'installed' ? 'would_install' : 'would_update';
  }
  if (!checkOnly && changed) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  }

  return {
    target: 'claude',
    scope,
    status,
    path: destPath
  };
}

function mergeAntigravityHooks(existingObj, templateObj = ANTIGRAVITY_HOOKS_TEMPLATE) {
  const base = (existingObj && typeof existingObj === 'object' && !Array.isArray(existingObj))
    ? JSON.parse(JSON.stringify(existingObj))
    : {};
  const hookKey = 'okf-enforcement';
  const desired = templateObj[hookKey];
  const hadKey = Object.prototype.hasOwnProperty.call(base, hookKey);

  if (hadKey && deepEqual(base[hookKey], desired)) {
    return { merged: base, changed: false, action: 'unchanged' };
  }

  base[hookKey] = JSON.parse(JSON.stringify(desired));
  return { merged: base, changed: true, action: hadKey ? 'updated' : 'installed' };
}

function installAntigravityHooks({ workspaceRoot, scope = 'project', homeDir = os.homedir(), checkOnly = false }) {
  const destPath = scope === 'user'
    ? path.join(homeDir, '.gemini', 'config', 'hooks.json')
    : path.join(workspaceRoot, '.agents', 'hooks.json');
  const existing = readExistingJsonObject(destPath);
  const { merged, changed, action } = mergeAntigravityHooks(existing, ANTIGRAVITY_HOOKS_TEMPLATE);

  let status = action;
  if (checkOnly && changed) {
    status = action === 'installed' ? 'would_install' : 'would_update';
  }
  if (!checkOnly && changed) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  }

  return {
    target: 'antigravity',
    scope,
    status,
    path: destPath
  };
}

function installHooks({
  workspaceRoot,
  targets = SUPPORTED_HOOK_TARGETS,
  scope = 'project',
  homeDir,
  claudeConfigDir,
  checkOnly = false,
  force = false
}) {
  if (scope !== 'project' && scope !== 'user') {
    throw new Error(`Invalid hook scope '${scope}'. Expected 'project' or 'user'.`);
  }
  const hasExplicitHome = homeDir !== undefined;
  const resolvedHomeDir = hasExplicitHome ? homeDir : os.homedir();
  const resolvedClaudeConfigDir = claudeConfigDir !== undefined
    ? (claudeConfigDir || null)
    : (hasExplicitHome ? null : (process.env.CLAUDE_CONFIG_DIR || null));
  const normalizedTargets = parseHookTargets(targets);
  const results = [];

  for (const target of normalizedTargets) {
    if (target === 'git') {
      results.push(installGitHook({ workspaceRoot, checkOnly, force }));
    } else if (target === 'claude') {
      results.push(installClaudeHooks({
        workspaceRoot,
        scope,
        homeDir: resolvedHomeDir,
        claudeConfigDir: resolvedClaudeConfigDir,
        checkOnly
      }));
    } else if (target === 'antigravity') {
      results.push(installAntigravityHooks({ workspaceRoot, scope, homeDir: resolvedHomeDir, checkOnly }));
    }
  }

  const success = results.every(r => r.status !== 'error');
  return {
    success,
    scope,
    checkOnly,
    results
  };
}

module.exports = {
  SUPPORTED_HOOK_TARGETS,
  PRE_COMMIT_TEMPLATE,
  CLAUDE_HOOKS_TEMPLATE,
  ANTIGRAVITY_HOOKS_TEMPLATE,
  isOkfCommand,
  isOkfHookGroup,
  parseHookTargets,
  mergeClaudeSettingsHooks,
  mergeAntigravityHooks,
  installGitHook,
  installClaudeHooks,
  installAntigravityHooks,
  installHooks
};
