'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_SKILLS_REPO_URL = 'https://github.com/eloybar/okf-skills.git';

function createSkillUpdater({ okfSkills, deprecatedSkills }) {
  function hasAllOkfSkills(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    return okfSkills.every(s => fs.existsSync(path.join(dirPath, s, 'SKILL.md')));
  }

  function discoverPrefixedProfileSkillDirs(homeDir, prefix, defaultPath, envDir) {
    const dirs = [defaultPath];
    if (envDir) {
      const envSkills = path.join(envDir, 'skills');
      if (!dirs.some(d => path.resolve(d).toLowerCase() === path.resolve(envSkills).toLowerCase())) {
        dirs.push(envSkills);
      }
    }
    if (fs.existsSync(homeDir)) {
      try {
        for (const entry of fs.readdirSync(homeDir, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.startsWith(prefix)) {
            const profSkills = path.join(homeDir, entry.name, 'skills');
            if (!dirs.some(d => path.resolve(d).toLowerCase() === path.resolve(profSkills).toLowerCase())) {
              dirs.push(profSkills);
            }
          }
        }
      } catch (e) {}
    }
    return dirs;
  }

  function discoverAgentSkillDirs(homeDir, agentFilter = 'All') {
    const antigravityDir = path.join(homeDir, '.gemini', 'config', 'skills');
    const claudeDirs = discoverPrefixedProfileSkillDirs(
      homeDir,
      '.claude-',
      path.join(homeDir, '.claude', 'skills'),
      process.env.CLAUDE_CONFIG_DIR
    );
    const codexDirs = discoverPrefixedProfileSkillDirs(
      homeDir,
      '.codex-',
      path.join(homeDir, '.codex', 'skills'),
      process.env.CODEX_HOME
    );
    const universalDir = path.join(homeDir, '.agents', 'skills');

    const normAgent = (agentFilter || 'All').toLowerCase();
    let candidates = [];
    if (normAgent === 'antigravity' || normAgent === 'gemini') {
      candidates = [antigravityDir];
    } else if (normAgent === 'claude') {
      candidates = claudeDirs;
    } else if (normAgent === 'codex') {
      candidates = codexDirs;
    } else if (normAgent === 'universal' || normAgent === 'agents') {
      candidates = [universalDir];
    } else {
      candidates = [antigravityDir, ...claudeDirs, ...codexDirs, universalDir];
    }

    const seen = new Set();
    const unique = [];
    for (const dir of candidates) {
      const key = path.resolve(dir).toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(dir);
      }
    }
    return unique;
  }

  function tryGitFastForward(repoDir) {
    if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) return false;
    try {
      const dirty = execFileSync('git', ['status', '--porcelain'], {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (dirty) return false;
      try {
        execFileSync('git', ['pull', '--ff-only'], {
          cwd: repoDir,
          stdio: ['ignore', 'pipe', 'ignore']
        });
      } catch {
        execFileSync('git', ['fetch', 'origin', 'main'], {
          cwd: repoDir,
          stdio: ['ignore', 'pipe', 'ignore']
        });
        execFileSync('git', ['reset', '--hard', 'origin/main'], {
          cwd: repoDir,
          stdio: ['ignore', 'pipe', 'ignore']
        });
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function copyDirContentsSync(srcDir, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const srcEntry = path.join(srcDir, entry.name);
      const destEntry = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        copyDirContentsSync(srcEntry, destEntry);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcEntry, destEntry);
      }
    }
  }

  function upgradeInstalledSkills(options = {}) {
    const homeDir = options.homeDir || process.env.OKF_SKILLS_HOME || os.homedir();
    const agentFilter = options.agent || 'All';
    const explicitSource = options.source || process.env.OKF_SKILLS_SOURCE || null;

    let sourceDir = null;
    let tempCloneDir = null;

    try {
      if (explicitSource && fs.existsSync(explicitSource) && hasAllOkfSkills(explicitSource)) {
        sourceDir = path.resolve(explicitSource);
      } else {
        const homeCloneDir = path.join(homeDir, 'okf-skills');
        if (fs.existsSync(path.join(homeCloneDir, '.git'))) {
          console.log(`[i] Pulling latest OKF skills in ${homeCloneDir}...`);
          tryGitFastForward(homeCloneDir);
        }

        const scriptRepoRoot = path.resolve(__dirname, '..', '..', '..');
        const allAgentSkillDirs = discoverAgentSkillDirs(homeDir, 'All').map(d => path.resolve(d).toLowerCase());
        const isScriptInsideAgentSkills = allAgentSkillDirs.includes(path.resolve(path.dirname(scriptRepoRoot)).toLowerCase());
        if (
          !isScriptInsideAgentSkills &&
          fs.existsSync(path.join(scriptRepoRoot, '.git')) &&
          hasAllOkfSkills(scriptRepoRoot) &&
          path.resolve(scriptRepoRoot).toLowerCase() !== path.resolve(homeCloneDir).toLowerCase()
        ) {
          tryGitFastForward(scriptRepoRoot);
        }

        if (!isScriptInsideAgentSkills && hasAllOkfSkills(scriptRepoRoot) && fs.existsSync(path.join(scriptRepoRoot, '.git'))) {
          sourceDir = scriptRepoRoot;
        } else if (hasAllOkfSkills(homeCloneDir)) {
          sourceDir = homeCloneDir;
        } else {
          const repoUrl = explicitSource || DEFAULT_SKILLS_REPO_URL;
          tempCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-skills-update-'));
          console.log(`[i] Fetching latest OKF skills from ${repoUrl}...`);
          execFileSync('git', ['clone', '--depth', '1', repoUrl, tempCloneDir], {
            stdio: ['ignore', 'pipe', 'pipe']
          });
          sourceDir = tempCloneDir;
        }
      }

      const targetDirs = discoverAgentSkillDirs(homeDir, agentFilter);
      console.log(`==========================================`);
      console.log(`     OKF Skills Multi-Agent Updater       `);
      console.log(`==========================================`);
      console.log(`Source: ${sourceDir}`);

      for (const targetDir of targetDirs) {
        console.log(`Installing/Updating OKF skills in ${targetDir}...`);
        fs.mkdirSync(targetDir, { recursive: true });
        for (const skill of okfSkills) {
          const srcPath = path.join(sourceDir, skill);
          const destPath = path.join(targetDir, skill);
          let effectiveDest = destPath;
          try {
            const lstat = fs.lstatSync(destPath);
            if (lstat.isSymbolicLink()) {
              if (fs.existsSync(destPath) && fs.statSync(destPath).isDirectory()) {
                effectiveDest = fs.realpathSync(destPath);
              } else {
                fs.rmSync(destPath, { recursive: true, force: true });
              }
            }
          } catch (e) {}
          if (path.resolve(srcPath).toLowerCase() === path.resolve(effectiveDest).toLowerCase()) {
            continue;
          }
          copyDirContentsSync(srcPath, effectiveDest);
          console.log(`[+] Copied ${skill}`);
        }
        for (const deprecatedSkill of deprecatedSkills) {
          const depPath = path.join(targetDir, deprecatedSkill);
          if (
            fs.existsSync(depPath) &&
            path.resolve(sourceDir).toLowerCase() !== path.resolve(depPath).toLowerCase() &&
            path.resolve(sourceDir, deprecatedSkill).toLowerCase() !== path.resolve(depPath).toLowerCase()
          ) {
            try {
              fs.rmSync(depPath, { recursive: true, force: true });
              console.log(`[-] Removed consolidated legacy skill ${deprecatedSkill}`);
            } catch (e) {}
          }
        }
      }

      console.log(`Operation complete!`);
      return { success: true, sourceDir, targetDirs };
    } finally {
      if (tempCloneDir && fs.existsSync(tempCloneDir)) {
        try {
          fs.rmSync(tempCloneDir, { recursive: true, force: true });
        } catch (e) {}
      }
    }
  }

  return {
    DEFAULT_SKILLS_REPO_URL,
    hasAllOkfSkills,
    discoverPrefixedProfileSkillDirs,
    discoverAgentSkillDirs,
    tryGitFastForward,
    copyDirContentsSync,
    upgradeInstalledSkills
  };
}

module.exports = {
  DEFAULT_SKILLS_REPO_URL,
  createSkillUpdater
};
