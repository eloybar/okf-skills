const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');

function compareVersions(v1, v2) {
  const parts1 = v1.split('.').map(Number);
  const parts2 = v2.split('.').map(Number);
  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const p1 = parts1[i] || 0;
    const p2 = parts2[i] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
}

function printVersionWarning(latestVersion, installedVersion) {
  console.warn(`\n[okf-lint] ⚠️ Warning: Your installed OKF skills (v${installedVersion}) are out of date.`);
  console.warn(`Latest version on GitHub is v${latestVersion}.`);
  console.warn(`To update, please run the installer script:`);
  console.warn(`  Windows (PowerShell): powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Agent All`);
  console.warn(`  macOS/Linux (Bash):   bash ./install.sh`);
  console.warn(`----------------------------------------\n`);
}

function checkSkillsVersion(installedVersion) {
  return new Promise((resolve) => {
    const cachePath = path.join(os.homedir(), '.okf-skills-version-cache.json');
    let cache = { lastChecked: 0, latestVersion: installedVersion };

    try {
      if (fs.existsSync(cachePath)) {
        cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      }
    } catch (e) {}

    const oneDayMs = 24 * 60 * 60 * 1000;
    if (Date.now() - cache.lastChecked < oneDayMs) {
      if (compareVersions(cache.latestVersion, installedVersion) > 0) {
        printVersionWarning(cache.latestVersion, installedVersion);
      }
      return resolve();
    }

    const url = 'https://raw.githubusercontent.com/eloybar/okf-skills/main/package.json';
    const req = https.get(url, { timeout: 1500 }, (res) => {
      if (res.statusCode !== 200) {
        return resolve();
      }
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let latestVersion = null;
        try {
          const pkg = JSON.parse(data);
          if (pkg && pkg.version) latestVersion = pkg.version;
        } catch (e) {
          const match = data.match(/"version":\s*"([0-9.]+)"/) || data.match(/version:\s*([0-9.]+)/);
          if (match) latestVersion = match[1].trim();
        }
        cache.lastChecked = Date.now();
        if (latestVersion) {
          cache.latestVersion = latestVersion;
          if (compareVersions(latestVersion, installedVersion) > 0) {
            printVersionWarning(latestVersion, installedVersion);
          }
        }
        try {
          fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');
        } catch (e) {}
        resolve();
      });
    });

    req.on('error', () => resolve());
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
  });
}

function stripFencedCodeBlocks(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && trimmed.slice(len).trim() === '') {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      out.push('');
      continue;
    }
    out.push(inFence ? '' : line);
  }
  return out.join('\n');
}

function auditSteeringNotices(workspaceRoot, targetVersion, options = {}) {
  const warnings = [];
  const platform = options.platform || process.platform;
  const steeringFilesToCheck = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.windsurfrules', '.clinerules', 'GEMINI.md'];
  for (const sName of steeringFilesToCheck) {
    const sPath = path.join(workspaceRoot, sName);
    if (!fs.existsSync(sPath)) continue;
    try {
      const steeringContent = fs.readFileSync(sPath, 'utf8');
      if (
        steeringContent.includes('Knowledge Bundle') ||
        steeringContent.includes('okf-maintain') ||
        steeringContent.includes('okf-steering-version') ||
        steeringContent.includes('Open Knowledge Format') ||
        steeringContent.includes('Steering Notice')
      ) {
        const versionMatch = steeringContent.match(/<!-- okf-steering-version:\s*([0-9.]+)\s*-->/);
        let isOutdated = false;
        if (versionMatch) {
          const steeringVersion = versionMatch[1].trim();
          if (compareVersions(steeringVersion, targetVersion) < 0) {
            isOutdated = true;
          }
        } else {
          isOutdated = true;
        }
        if (
          !steeringContent.includes('Pre-Completion Verification Gate') ||
          !steeringContent.includes('Pre-Work Grounding Gate') ||
          !steeringContent.includes('Model-Tier Routing')
        ) {
          isOutdated = true;
        }
        const nonFenced = stripFencedCodeBlocks(steeringContent);
        const hasHardcodedUserPath = /\bnode(?:\.exe)?\s+["']?(?:[A-Za-z]:[\\/]Users|\/(?:Users|home))[\\/][^\\/\s"']+[\\/][^\r\n]*okf-(?:lint|query|maintain)[\\/]scripts[\\/]/i.test(nonFenced);
        const hasWinTildePath = platform === 'win32' && /\bnode(?:\.exe)?\s+["']?~\//.test(nonFenced);
        if (isOutdated) {
          warnings.push(`[${sName}] Warning: Steering notice appears to be outdated or missing the Pre-Work Gate / Pre-Completion Gate / version tag (expected version ${targetVersion}). Run okf-maintain --sync-steering (after user approval) to sync.`);
        } else if (hasHardcodedUserPath) {
          warnings.push(`[${sName}] Warning: Steering notice contains a hardcoded per-user skills path that breaks across machines/developers. Run okf-maintain --sync-steering (after user approval) to replace it with a portable $HOME/ path.`);
        } else if (hasWinTildePath) {
          warnings.push(`[${sName}] Warning: Steering notice uses ~/ in a node invocation on Windows, which PowerShell does not expand. Run okf-maintain --sync-steering (after user approval) to replace it with a portable $HOME/ path.`);
        }
      }
    } catch (e) {}
  }
  return warnings;
}

module.exports = {
  compareVersions,
  printVersionWarning,
  checkSkillsVersion,
  auditSteeringNotices
};
