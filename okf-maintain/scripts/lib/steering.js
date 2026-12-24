const fs = require('fs');
const path = require('path');
const os = require('os');

// Canonical steering template version — bumped manually only when buildSteeringDirectivesBlock
// template text changes, independent of package.json suite patch/minor releases.
const TARGET_STEERING_VERSION = '1.10.0';

const KNOWN_STEERING_HEADING_RE = /^##\s+(?:(?:📂\s*)?Knowledge Bundle(?:\s*\/\s*OKF)?|(?:⚡\s*)?Pre-Work Grounding Gate(?:\s*\(MANDATORY\))?|(?:⚡\s*)?Pre-Completion Verification Gate(?:\s*\(MANDATORY\))?)\s*$/;
const ANY_LEVEL_OKF_HEADING_RE = /^(#{1,6})\s+(?:(?:📂\s*)?Knowledge Bundle(?:\s*\/\s*OKF)?|(?:⚡\s*)?Pre-Work Grounding Gate(?:\s*\(MANDATORY\))?|(?:⚡\s*)?Pre-Completion Verification Gate(?:\s*\(MANDATORY\))?)\s*$/;
const VERSION_TAG_RE = /<!--\s*okf-steering-version:\s*([0-9.]+)\s*-->/;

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

function hasOkfSkillsDir(dirPath) {
  if (!dirPath) return false;
  try {
    return (
      fs.existsSync(path.join(dirPath, 'okf-query', 'scripts', 'query.js')) &&
      fs.existsSync(path.join(dirPath, 'okf-maintain', 'scripts', 'maintain.js'))
    );
  } catch (e) {
    return false;
  }
}

const SKILLS_BASE_INVOCATION_RE = /\bnode(?:\.exe)?\s+(?:"([^"\r\n]*?)|'([^'\r\n]*?)|([^\s`"']*?))okf-(?:lint|query|maintain)[\\/]scripts[\\/](?:lint|query|maintain)\.js/;

function matchSkillsBase(text) {
  const match = String(text || '').match(SKILLS_BASE_INVOCATION_RE);
  if (!match) return null;
  const raw = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\\/g, '/');
  if (raw === '') return '';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function extractExistingSkillsBase(content) {
  if (!content) return null;
  const firstHeading = findFirstOkfHeading(content);
  if (firstHeading) {
    const scoped = matchSkillsBase(stripFencedCodeBlocks(content.slice(firstHeading.index)));
    if (scoped !== null) return scoped;
  }
  return matchSkillsBase(stripFencedCodeBlocks(content));
}

function isHardcodedUserHomePath(base, homeDir) {
  const norm = String(base || '').replace(/\\/g, '/');
  if (!norm) return false;
  if (/^[A-Za-z]:\/Users\/[^/]+\//i.test(norm) || /^\/(?:Users|home)\/[^/]+\//.test(norm)) {
    return true;
  }
  if (homeDir && path.isAbsolute(norm)) {
    const rel = path.relative(path.resolve(homeDir), path.resolve(norm));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}

function stripUserHomePrefix(base, homeDir) {
  const norm = String(base || '').replace(/\\/g, '/');
  if (homeDir && path.isAbsolute(norm)) {
    const rel = path.relative(path.resolve(homeDir), path.resolve(norm));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const clean = rel.replace(/\\/g, '/');
      return clean.endsWith('/') ? clean : `${clean}/`;
    }
  }
  const winMatch = norm.match(/^[A-Za-z]:\/Users\/[^/]+\/(.+)$/i);
  if (winMatch) {
    return winMatch[1].endsWith('/') ? winMatch[1] : `${winMatch[1]}/`;
  }
  const posixMatch = norm.match(/^\/(?:Users|home)\/[^/]+\/(.+)$/);
  if (posixMatch) {
    return posixMatch[1].endsWith('/') ? posixMatch[1] : `${posixMatch[1]}/`;
  }
  return null;
}

function expandSkillsBaseToFsPath(base, workspaceRoot, homeDir) {
  if (!base) return workspaceRoot || '';
  const norm = String(base).replace(/\\/g, '/');
  if (norm.startsWith('$HOME/') || norm.startsWith('${HOME}/')) {
    const suffix = norm.replace(/^\$\{?HOME\}?\//, '');
    return homeDir ? path.join(homeDir, suffix) : '';
  }
  if (norm.startsWith('~/')) {
    return homeDir ? path.join(homeDir, norm.slice(2)) : '';
  }
  if (path.isAbsolute(norm) || /^[A-Za-z]:\//.test(norm)) {
    return path.normalize(norm);
  }
  return workspaceRoot ? path.resolve(workspaceRoot, norm) : path.resolve(norm);
}

function formatScriptInvocation(skillsBase, scriptRelPath) {
  const full = `${skillsBase}${scriptRelPath}`;
  if (/[\s$]/.test(full)) {
    return `"${full}"`;
  }
  return full;
}

function iterateNonFencedLines(text, onLine) {
  const lines = String(text || '').split('\n');
  let offset = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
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
      onLine(line, trimmed, offset, true);
      offset += rawLine.length + 1;
      continue;
    }

    const result = onLine(line, trimmed, offset, inFence);
    if (result !== undefined) return result;
    offset += rawLine.length + 1;
  }
  return null;
}

function stripFencedCodeBlocks(text) {
  const out = [];
  iterateNonFencedLines(text, (line, trimmed, offset, inFence) => {
    out.push(inFence ? '' : line);
    return undefined;
  });
  return out.join('\n');
}

function scanMarkdownHeadings(text, onHeading) {
  return iterateNonFencedLines(text, (line, trimmed, offset, inFence) => {
    if (inFence) return undefined;
    return onHeading(line, trimmed, offset);
  });
}

function findFirstOkfHeading(content) {
  return scanMarkdownHeadings(content, (line, trimmed, offset) => {
    const match = trimmed.match(ANY_LEVEL_OKF_HEADING_RE);
    if (match) {
      return { index: offset, level: match[1].length, line: trimmed };
    }
    return undefined;
  });
}

function findUnexpectedHeadings(regionText) {
  const unexpected = [];
  scanMarkdownHeadings(regionText, (line, trimmed) => {
    if (/^#{1,6}\s+\S/.test(trimmed) && !KNOWN_STEERING_HEADING_RE.test(trimmed)) {
      unexpected.push(trimmed);
    }
    return undefined;
  });
  return unexpected;
}

// Path prefix for invoking the OKF skill scripts, as seen from the workspace root:
// workspace-relative when the skills live inside the repo, portable `$HOME/` when under
// the user's home directory (preferring shared `.agents/skills/` over profile dirs), and
// preserving existing valid skills bases during `--sync-steering`. Always ends with '/' (or is '').
function resolveSkillsBase(workspaceRoot, options = {}) {
  const skillsRoot = options.skillsRoot || path.resolve(__dirname, '..', '..', '..');
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const existingContent = options.existingContent || null;

  // Step A: Preserve existing valid skills base when syncing an existing steering file
  const existingBase = existingContent ? extractExistingSkillsBase(existingContent) : null;
  if (existingBase !== null) {
    if (isHardcodedUserHomePath(existingBase, homeDir)) {
      const relSuffix = stripUserHomePrefix(existingBase, homeDir);
      const universalDir = path.join(homeDir, '.agents', 'skills');
      if (hasOkfSkillsDir(universalDir)) {
        return '$HOME/.agents/skills/';
      }
      if (relSuffix && hasOkfSkillsDir(path.join(homeDir, relSuffix))) {
        return `$HOME/${relSuffix}`;
      }
    } else {
      const expanded = expandSkillsBaseToFsPath(existingBase, workspaceRoot, homeDir);
      if (hasOkfSkillsDir(expanded)) {
        if (platform === 'win32' && existingBase.startsWith('~/')) {
          return `$HOME/${existingBase.slice(2)}`;
        }
        return existingBase;
      }
    }
  }

  // Step B: Workspace-root & workspace-local resolution
  if (
    workspaceRoot &&
    !options.skillsRoot &&
    hasOkfSkillsDir(workspaceRoot)
  ) {
    return '';
  }
  const isInside = (rel) => rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  const relWs = workspaceRoot ? path.relative(workspaceRoot, skillsRoot) : skillsRoot;
  if (relWs === '') return '';
  if (isInside(relWs) && (!relWs.startsWith('.') || path.resolve(workspaceRoot) !== path.resolve(homeDir))) {
    return relWs.replace(/\\/g, '/') + '/';
  }

  // Step C: Home-directory portable resolution — cross-OS $HOME/ + shared .agents/skills preference
  const relHome = path.relative(homeDir, skillsRoot);
  if (isInside(relHome)) {
    const normRelHome = relHome.replace(/\\/g, '/');
    if (normRelHome !== '.agents/skills' && hasOkfSkillsDir(path.join(homeDir, '.agents', 'skills'))) {
      return '$HOME/.agents/skills/';
    }
    return `$HOME/${normRelHome}/`;
  }
  if (hasOkfSkillsDir(path.join(homeDir, '.agents', 'skills'))) {
    return '$HOME/.agents/skills/';
  }

  // Step D: Fallback outside workspace & home
  if (isInside(relWs)) return relWs.replace(/\\/g, '/') + '/';
  return skillsRoot.replace(/\\/g, '/') + '/';
}

function buildSteeringDirectivesBlock(bundleRelPath, targetVersion, skillsBase = '') {
  const b = bundleRelPath;
  const s = skillsBase;
  const lintCmd = formatScriptInvocation(s, 'okf-lint/scripts/lint.js');
  const maintainCmd = formatScriptInvocation(s, 'okf-maintain/scripts/maintain.js');
  const queryCmd = formatScriptInvocation(s, 'okf-query/scripts/query.js');
  return `## 📂 Knowledge Bundle / OKF
Architecture, contracts and procedures for this repository are documented in the OKF bundle at \`${b}/\` (start at \`${b}/index.md\`). Run OKF tools from the repo root. If nested or additional workspace bundles exist, update every bundle affected by your work (using the closest parent \`okf/\`). Skip \`--drift\` on pure read-only Q&A; before planning, editing code, or starting live troubleshooting/ops, run \`node ${lintCmd} --drift\` (and \`node ${maintainCmd}\` only if drift is reported).

## ⚡ Pre-Work Grounding Gate (MANDATORY)
Before answering questions about the system, planning, troubleshooting, or editing:
1. **Search:** \`node ${queryCmd} --search <keywords>\` (or read \`${b}/index.md\`).
2. **Per-file context:** \`node ${queryCmd} --file <path[,path2,...]>\` before analyzing or editing files (batch multiple paths in one comma-separated call); if nothing matches, search by module name.
3. **Cite** the concept(s) you used, or state "OKF Check: no matching concept for <topic>".
4. **Model-Tier Routing:** use the model's **High** setting for bootstrapping, architecture discovery and planning; switch to **Medium** once the plan is approved, for implementation and upkeep.

## ⚡ Pre-Completion Verification Gate (MANDATORY)
Before reporting work complete after changing code, performing live troubleshooting/device/server operations, or uncovering durable findings (even when 0 local repo files were edited):
1. **Semantic Concept & Source Binding Upkeep:** update affected concepts, or create one, when you change a schema, component, API, configuration, build/deploy step, or live device/server state, or diagnose a root cause, workaround, or durable constraint. Bind new or changed source files in the concept's \`resource:\`/\`sources:\` frontmatter, and add a dated line to \`${b}/log.md\` (for every affected bundle).
2. **Maintain:** \`node ${maintainCmd}\` (refreshes edited concept timestamps, the \`## Not yet specified\` frontier, and \`log.md\`; pass \`--viz\` to rebuild \`viz.html\`).
3. **Lint:** \`node ${lintCmd} --drift\`. It must report 0 errors and 0 warnings, except outdated steering notices awaiting user approval for \`--sync-steering\` (use \`;\` rather than \`&&\` when chaining commands in Windows PowerShell).

<!-- okf-steering-version: ${targetVersion} -->`;
}

function inspectAndSyncSteeringFile(filePath, workspaceRoot, bundleRoot, targetVersion, dryRun = false, options = {}) {
  if (!fs.existsSync(filePath)) return { exists: false, outdated: false, updated: false };
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');

  // Check if file is related to OKF
  const isOkfRelated = content.includes('Knowledge Bundle') ||
                       content.includes('okf-maintain') ||
                       content.includes('okf-steering-version') ||
                       content.includes('Open Knowledge Format');
  if (!isOkfRelated) return { exists: true, outdated: false, updated: false };

  const versionMatch = content.match(VERSION_TAG_RE);
  let isOutdated = false;
  if (versionMatch) {
    const v = versionMatch[1].trim();
    if (compareVersions(v, targetVersion) < 0) {
      isOutdated = true;
    }
  } else {
    isOutdated = true;
  }

  if (!content.includes('Pre-Completion Verification Gate') ||
      !content.includes('Pre-Work Grounding Gate') ||
      !content.includes('Model-Tier Routing')) {
    isOutdated = true;
  }

  const platform = options.platform || process.platform;
  const nonFenced = stripFencedCodeBlocks(content);
  if (platform === 'win32' && /\bnode(?:\.exe)?\s+["']?~\//.test(nonFenced)) {
    isOutdated = true;
  }

  const existingBase = extractExistingSkillsBase(content);
  if (existingBase && isHardcodedUserHomePath(existingBase, options.homeDir || os.homedir())) {
    isOutdated = true;
  }

  if (!isOutdated) {
    return { exists: true, outdated: false, updated: false };
  }

  if (dryRun) {
    return { exists: true, outdated: true, updated: false };
  }

  const bundleRel = path.relative(workspaceRoot, bundleRoot).replace(/\\/g, '/') || '.';
  const skillsBase = resolveSkillsBase(workspaceRoot, { ...options, existingContent: content });
  const newBlock = buildSteeringDirectivesBlock(bundleRel, targetVersion, skillsBase);

  const firstHeading = findFirstOkfHeading(content);
  const versionStart = versionMatch ? versionMatch.index : -1;
  const versionEnd = versionMatch ? versionMatch.index + versionMatch[0].length : -1;

  let newContent = content;
  if (firstHeading && versionMatch && firstHeading.index < versionStart) {
    const span = content.slice(firstHeading.index, versionEnd);
    const unexpected = findUnexpectedHeadings(span);
    if (unexpected.length > 0) {
      return {
        exists: true,
        outdated: true,
        updated: false,
        skippedCustomContent: true,
        unexpectedHeadings: unexpected
      };
    }
    newContent = content.slice(0, firstHeading.index) + newBlock + content.slice(versionEnd);
  } else if (versionMatch) {
    if (firstHeading) {
      const unexpected = findUnexpectedHeadings(content.slice(firstHeading.index));
      return {
        exists: true,
        outdated: true,
        updated: false,
        skippedCustomContent: true,
        unexpectedHeadings: unexpected.length > 0 ? unexpected : [firstHeading.line]
      };
    }
    newContent = content.slice(0, versionStart) + newBlock + content.slice(versionEnd);
  } else if (firstHeading) {
    const span = content.slice(firstHeading.index);
    const unexpected = findUnexpectedHeadings(span);
    if (unexpected.length > 0) {
      return {
        exists: true,
        outdated: true,
        updated: false,
        skippedCustomContent: true,
        unexpectedHeadings: unexpected
      };
    }
    const prefix = content.slice(0, firstHeading.index).trimEnd();
    newContent = (prefix ? `${prefix}\n\n` : '') + `${newBlock}\n`;
  } else {
    const prefix = content.trimEnd();
    newContent = (prefix ? `${prefix}\n\n` : '') + `${newBlock}\n`;
  }

  if (newContent === content) {
    return { exists: true, outdated: false, updated: false };
  }

  fs.writeFileSync(filePath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return { exists: true, outdated: true, updated: true };
}

module.exports = {
  TARGET_STEERING_VERSION,
  compareVersions,
  resolveSkillsBase,
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile,
  extractExistingSkillsBase,
  isHardcodedUserHomePath,
  findUnexpectedHeadings
};
