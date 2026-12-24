'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  TARGET_STEERING_VERSION,
  resolveSkillsBase,
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile
} = require('./steering.js');
const {
  isOkfHookGroup,
  parseHookTargets,
  installHooks
} = require('./hooks-installer.js');

const STEERING_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'GEMINI.md'
];

function isOkfSteeringText(text) {
  return (
    text.includes('Knowledge Bundle') ||
    text.includes('okf-maintain') ||
    text.includes('okf-steering-version') ||
    text.includes('Open Knowledge Format')
  );
}

function detectActiveAgentRuntime({ env = process.env, workspaceRoot = null, scriptDir = __dirname } = {}) {
  const e = env || {};
  if (e.ANTIGRAVITY_CONVERSATION_ID || e.ANTIGRAVITY_LS_ADDRESS) {
    return 'antigravity';
  }
  if (e.CLAUDE_SESSION_ID || e.CLAUDE_CONFIG_DIR || e.CLAUDECODE) {
    return 'claude';
  }
  const dir = String(scriptDir || '');
  if (/[\\/]\.claude(?:-[^\\/]+)?[\\/]/i.test(dir)) {
    return 'claude';
  }
  if (/[\\/]\.gemini[\\/]/i.test(dir)) {
    return 'antigravity';
  }
  if (workspaceRoot) {
    const hasClaude = fs.existsSync(path.join(workspaceRoot, 'CLAUDE.md'));
    const hasAgents = fs.existsSync(path.join(workspaceRoot, 'AGENTS.md'));
    const hasGemini = fs.existsSync(path.join(workspaceRoot, 'GEMINI.md'));
    if (hasClaude && !hasAgents) return 'claude';
    if ((hasAgents || hasGemini) && !hasClaude) return 'antigravity';
  }
  return null;
}

function hasUserGlobalHookInstalled({ target, homeDir = os.homedir(), claudeConfigDir = null } = {}) {
  try {
    if (target === 'claude') {
      const cfgDir = claudeConfigDir ? path.resolve(claudeConfigDir) : path.join(homeDir, '.claude');
      const settingsPath = path.join(cfgDir, 'settings.json');
      if (!fs.existsSync(settingsPath)) return false;
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      return Boolean(
        parsed &&
        parsed.hooks &&
        Array.isArray(parsed.hooks.Stop) &&
        parsed.hooks.Stop.some(g => isOkfHookGroup(g))
      );
    }
    if (target === 'antigravity') {
      const hooksPath = path.join(homeDir, '.gemini', 'config', 'hooks.json');
      if (!fs.existsSync(hooksPath)) return false;
      const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
      return Boolean(
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Object.prototype.hasOwnProperty.call(parsed, 'okf-enforcement')
      );
    }
  } catch (e) {
    return false;
  }
  return false;
}

function canonicalDir(p) {
  if (!p || typeof p !== 'string') return '';
  let resolved = path.resolve(p);
  try {
    resolved = typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(resolved)
      : fs.realpathSync(resolved);
  } catch (e) {}
  return resolved.replace(/\\+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function findGitTopLevel(workspaceRoot) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return null;
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return out ? path.resolve(out) : null;
  } catch (e) {
    return null;
  }
}

function resolveClaudeProfileDir({
  claudeConfigDir,
  hasExplicitHome = false,
  env = process.env,
  transcriptPath = null,
  scriptDir = __dirname
} = {}) {
  if (claudeConfigDir) {
    return path.resolve(claudeConfigDir);
  }
  if (!hasExplicitHome && env && env.CLAUDE_CONFIG_DIR) {
    return path.resolve(env.CLAUDE_CONFIG_DIR);
  }
  if (transcriptPath && typeof transcriptPath === 'string') {
    const m = transcriptPath.match(/^(.+[\\/]\.claude(?:-[^\\/]+)?)[\\/]projects[\\/]/i);
    if (m && m[1]) {
      return path.resolve(m[1]);
    }
  }
  if (!hasExplicitHome && scriptDir && typeof scriptDir === 'string') {
    const m = scriptDir.match(/^(.+[\\/]\.claude(?:-[^\\/]+)?)[\\/]skills[\\/]/i);
    if (m && m[1]) {
      return path.resolve(m[1]);
    }
  }
  return null;
}

function isInsideGitRepo(workspaceRoot) {
  if (!workspaceRoot) return false;
  try {
    if (fs.existsSync(path.join(workspaceRoot, '.git'))) return true;
  } catch (e) {}
  return Boolean(findGitTopLevel(workspaceRoot));
}

function resolveBootstrapHookPlan({
  workspaceRoot,
  hooksArg = 'auto',
  scope = 'project',
  runtime = null,
  homeDir = os.homedir(),
  claudeConfigDir = null,
  gitRoot = undefined
} = {}) {
  const normalizedArg = String(hooksArg === null || hooksArg === undefined ? 'auto' : hooksArg).trim().toLowerCase();
  if (normalizedArg === 'none' || normalizedArg === 'skip' || normalizedArg === 'false') {
    return { targets: [], skippedUserGlobal: [] };
  }
  if (normalizedArg && normalizedArg !== 'auto') {
    return { targets: parseHookTargets(hooksArg), skippedUserGlobal: [] };
  }

  const targets = [];
  const skippedUserGlobal = [];

  if (scope === 'project') {
    const resolvedGitRoot = gitRoot !== undefined ? gitRoot : findGitTopLevel(workspaceRoot);
    if (resolvedGitRoot && canonicalDir(resolvedGitRoot) === canonicalDir(workspaceRoot)) {
      targets.push('git');
    }
  }

  let agentCandidates = [];
  if (runtime === 'claude') {
    agentCandidates = ['claude'];
  } else if (runtime === 'antigravity') {
    agentCandidates = ['antigravity'];
  } else {
    const hasClaudeMarker =
      fs.existsSync(path.join(workspaceRoot, 'CLAUDE.md')) ||
      fs.existsSync(path.join(workspaceRoot, '.claude'));
    const hasAgMarker =
      fs.existsSync(path.join(workspaceRoot, 'AGENTS.md')) ||
      fs.existsSync(path.join(workspaceRoot, 'GEMINI.md')) ||
      fs.existsSync(path.join(workspaceRoot, '.agents'));
    if (hasClaudeMarker) agentCandidates.push('claude');
    if (hasAgMarker) agentCandidates.push('antigravity');
    if (agentCandidates.length === 0) {
      agentCandidates = ['claude', 'antigravity'];
    }
  }

  for (const t of agentCandidates) {
    if (scope === 'project' && hasUserGlobalHookInstalled({ target: t, homeDir, claudeConfigDir })) {
      skippedUserGlobal.push({
        target: t,
        scope,
        status: 'skipped_user_global',
        reason: 'User-global OKF hook already installed'
      });
    } else {
      targets.push(t);
    }
  }

  return { targets, skippedUserGlobal };
}

function resolveBootstrapSteeringFiles({ workspaceRoot, steeringArg = null, runtime = null } = {}) {
  if (steeringArg && typeof steeringArg === 'string') {
    const list = steeringArg.split(',').map(s => s.trim()).filter(Boolean);
    if (list.length > 0) return list;
  }

  const existingOkf = [];
  for (const sName of STEERING_FILES) {
    const sPath = path.join(workspaceRoot, sName);
    if (!fs.existsSync(sPath)) continue;
    try {
      const raw = fs.readFileSync(sPath, 'utf8');
      if (isOkfSteeringText(raw)) {
        existingOkf.push(sName);
      }
    } catch (e) {}
  }
  if (existingOkf.length > 0) return existingOkf;

  if (runtime === 'claude' || fs.existsSync(path.join(workspaceRoot, 'CLAUDE.md'))) {
    return ['CLAUDE.md'];
  }
  return ['AGENTS.md'];
}

function resolveBootstrapBundleRoot({ workspaceRoot, bundleArg = null } = {}) {
  if (bundleArg) return path.resolve(workspaceRoot, bundleArg);
  const docsOkf = path.join(workspaceRoot, 'docs', 'okf');
  if (fs.existsSync(docsOkf)) return docsOkf;
  const rootOkf = path.join(workspaceRoot, 'okf');
  if (fs.existsSync(rootOkf)) return rootOkf;
  if (fs.existsSync(path.join(workspaceRoot, 'docs'))) return docsOkf;
  return rootOkf;
}

function bootstrapWorkspace({
  workspaceRoot,
  bundleArg = null,
  steeringArg = null,
  hooksArg = 'auto',
  scope = 'project',
  checkOnly = false,
  force = false,
  runtime,
  homeDir,
  claudeConfigDir,
  transcriptPath = null,
  scriptDir = __dirname,
  env = process.env,
  skillsRoot
} = {}) {
  if (scope !== 'project' && scope !== 'user') {
    throw new Error(`Invalid hook scope '${scope}'. Expected 'project' or 'user'.`);
  }
  const hasExplicitHome = homeDir !== undefined;
  const resolvedHomeDir = hasExplicitHome ? homeDir : os.homedir();
  const resolvedClaudeConfigDir = resolveClaudeProfileDir({
    claudeConfigDir,
    hasExplicitHome,
    env,
    transcriptPath,
    scriptDir
  });
  const activeRuntime = runtime !== undefined
    ? runtime
    : detectActiveAgentRuntime({ env, workspaceRoot, scriptDir });

  // 1. Bundle scaffold (never overwrites existing files)
  const bundleRoot = resolveBootstrapBundleRoot({ workspaceRoot, bundleArg });
  const bundleRel = path.relative(workspaceRoot, bundleRoot).replace(/\\/g, '/') || '.';
  const indexPath = path.join(bundleRoot, 'index.md');
  const logPath = path.join(bundleRoot, 'log.md');
  const hasIndex = fs.existsSync(indexPath);
  const hasLog = fs.existsSync(logPath);
  const repoTitle = path.basename(path.resolve(workspaceRoot)) || 'Project';
  const today = new Date().toISOString().slice(0, 10);

  if (!checkOnly) {
    if (!hasIndex || !hasLog) {
      fs.mkdirSync(bundleRoot, { recursive: true });
    }
    if (!hasIndex) {
      const indexContent = `---\nokf_version: 0.2\n---\n\n# ${repoTitle} Knowledge Bundle\n\n## Concepts\n\n## Not yet specified\n`;
      fs.writeFileSync(indexPath, indexContent, 'utf8');
    }
    if (!hasLog) {
      const logContent = `# Change Log\n\nNewest changes recorded chronologically.\n\n## ${today}\n- Bootstrapped OKF v0.2 knowledge bundle.\n`;
      fs.writeFileSync(logPath, logContent, 'utf8');
    }
  }

  const bundle = {
    root: bundleRoot,
    relativePath: bundleRel,
    index: {
      path: indexPath,
      status: hasIndex ? 'unchanged' : (checkOnly ? 'would_create' : 'created')
    },
    log: {
      path: logPath,
      status: hasLog ? 'unchanged' : (checkOnly ? 'would_create' : 'created')
    }
  };

  // 2. Steering files
  const steeringFiles = resolveBootstrapSteeringFiles({
    workspaceRoot,
    steeringArg,
    runtime: activeRuntime
  });
  const steering = [];
  for (const sName of steeringFiles) {
    const sPath = path.join(workspaceRoot, sName);
    if (!fs.existsSync(sPath)) {
      const skillsBase = resolveSkillsBase(workspaceRoot, { skillsRoot, homeDir: resolvedHomeDir });
      if (!checkOnly) {
        const block = buildSteeringDirectivesBlock(bundleRel, TARGET_STEERING_VERSION, skillsBase);
        fs.writeFileSync(sPath, `# Agent Steering & Knowledge Guidelines\n\n${block}\n`, 'utf8');
      }
      steering.push({ file: sName, path: sPath, status: checkOnly ? 'would_create' : 'created' });
      continue;
    }

    const raw = fs.readFileSync(sPath, 'utf8');
    if (!isOkfSteeringText(raw)) {
      if (!checkOnly) {
        const eol = raw.includes('\r\n') ? '\r\n' : '\n';
        const skillsBase = resolveSkillsBase(workspaceRoot, { skillsRoot, homeDir: resolvedHomeDir });
        const block = buildSteeringDirectivesBlock(bundleRel, TARGET_STEERING_VERSION, skillsBase);
        const trimmed = raw.replace(/\r\n/g, '\n').trimEnd();
        const combined = (trimmed ? `${trimmed}\n\n` : '') + `${block}\n`;
        fs.writeFileSync(sPath, eol === '\r\n' ? combined.replace(/\n/g, '\r\n') : combined, 'utf8');
      }
      steering.push({ file: sName, path: sPath, status: checkOnly ? 'would_append' : 'appended' });
      continue;
    }

    const res = inspectAndSyncSteeringFile(
      sPath,
      workspaceRoot,
      bundleRoot,
      TARGET_STEERING_VERSION,
      checkOnly,
      { skillsRoot, homeDir: resolvedHomeDir }
    );
    if (res.skippedCustomContent) {
      steering.push({
        file: sName,
        path: sPath,
        status: 'skipped_custom',
        unexpectedHeadings: res.unexpectedHeadings || []
      });
    } else if (res.outdated && checkOnly) {
      steering.push({ file: sName, path: sPath, status: 'would_update' });
    } else if (res.updated) {
      steering.push({ file: sName, path: sPath, status: 'updated' });
    } else {
      steering.push({ file: sName, path: sPath, status: 'unchanged' });
    }
  }

  // 3. Hooks
  const plan = resolveBootstrapHookPlan({
    workspaceRoot,
    hooksArg,
    scope,
    runtime: activeRuntime,
    homeDir: resolvedHomeDir,
    claudeConfigDir: resolvedClaudeConfigDir
  });
  let installedResults = [];
  if (plan.targets.length > 0) {
    const hookRes = installHooks({
      workspaceRoot,
      targets: plan.targets,
      scope,
      homeDir: resolvedHomeDir,
      claudeConfigDir: resolvedClaudeConfigDir,
      checkOnly,
      force
    });
    installedResults = hookRes.results;
  }
  const hooks = [...installedResults, ...plan.skippedUserGlobal];

  return {
    success: true,
    checkOnly,
    runtime: activeRuntime,
    scope,
    bundle,
    steering,
    hooks
  };
}

module.exports = {
  STEERING_FILES,
  canonicalDir,
  findGitTopLevel,
  resolveClaudeProfileDir,
  isOkfSteeringText,
  detectActiveAgentRuntime,
  hasUserGlobalHookInstalled,
  isInsideGitRepo,
  resolveBootstrapHookPlan,
  resolveBootstrapSteeringFiles,
  resolveBootstrapBundleRoot,
  bootstrapWorkspace
};
