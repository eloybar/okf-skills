const fs = require('fs');
const path = require('path');
const os = require('os');

// Canonical steering template version — bumped manually only when buildSteeringDirectivesBlock
// template text changes, independent of package.json suite patch/minor releases.
const TARGET_STEERING_VERSION = '1.9.3';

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

// Path prefix for invoking the OKF skill scripts, as seen from the workspace root:
// workspace-relative when the skills live inside the repo, `~/`-relative on POSIX when
// under the user's home directory, forward-slash absolute on Windows (PowerShell does not
// expand `~/` when passed as an argument to `node`). Always ends with '/' (or is '').
function resolveSkillsBase(workspaceRoot, options = {}) {
  const skillsRoot = options.skillsRoot || path.resolve(__dirname, '..', '..', '..');
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  if (
    workspaceRoot &&
    !options.skillsRoot &&
    fs.existsSync(path.join(workspaceRoot, 'okf-query', 'scripts', 'query.js')) &&
    fs.existsSync(path.join(workspaceRoot, 'okf-maintain', 'scripts', 'maintain.js'))
  ) {
    return '';
  }
  const isInside = (rel) => rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  const relWs = workspaceRoot ? path.relative(workspaceRoot, skillsRoot) : skillsRoot;
  if (relWs === '') return '';
  if (isInside(relWs) && (!relWs.startsWith('.') || path.resolve(workspaceRoot) !== path.resolve(homeDir))) {
    return relWs.replace(/\\/g, '/') + '/';
  }
  if (platform !== 'win32') {
    const relHome = path.relative(homeDir, skillsRoot);
    if (isInside(relHome)) return '~/' + relHome.replace(/\\/g, '/') + '/';
  }
  if (isInside(relWs)) return relWs.replace(/\\/g, '/') + '/';
  return skillsRoot.replace(/\\/g, '/') + '/';
}

function buildSteeringDirectivesBlock(bundleRelPath, targetVersion, skillsBase = '') {
  const b = bundleRelPath;
  const s = skillsBase;
  return `## 📂 Knowledge Bundle / OKF
Architecture, contracts and procedures for this repository are documented in the OKF bundle at \`${b}/\` (start at \`${b}/index.md\`). Run OKF tools from the repo root. If nested bundles exist, use the closest parent \`okf/\` of the file you are working on. Skip \`--drift\` on pure read-only Q&A; before planning or editing code, run \`node ${s}okf-lint/scripts/lint.js --drift\` (and \`node ${s}okf-maintain/scripts/maintain.js\` only if drift is reported).

## ⚡ Pre-Work Grounding Gate (MANDATORY)
Before answering questions about the system, planning, or editing:
1. **Search:** \`node ${s}okf-query/scripts/query.js --search <keywords>\` (or read \`${b}/index.md\`).
2. **Per-file context:** \`node ${s}okf-query/scripts/query.js --file <path[,path2,...]>\` before analyzing or editing files (batch multiple paths in one comma-separated call); if nothing matches, search by module name.
3. **Cite** the concept(s) you used, or state "OKF Check: no matching concept for <topic>".
4. **Model-Tier Routing:** use the model's **High** setting for bootstrapping, architecture discovery and planning; switch to **Medium** once the plan is approved, for implementation and upkeep.

## ⚡ Pre-Completion Verification Gate (MANDATORY)
Before reporting work complete after changing code:
1. **Semantic Concept & Source Binding Upkeep:** update affected concepts, or create one, when you change a schema, component, API, configuration or build/deploy step, or learn a durable constraint or pattern. Bind new or changed source files in the concept's \`resource:\`/\`sources:\` frontmatter, and add a dated line to \`${b}/log.md\`.
2. **Maintain:** \`node ${s}okf-maintain/scripts/maintain.js\` (refreshes edited concept timestamps, the \`## Not yet specified\` frontier, and \`log.md\`; pass \`--viz\` to rebuild \`viz.html\`).
3. **Lint:** \`node ${s}okf-lint/scripts/lint.js --drift\`. It must report 0 errors and 0 warnings, except outdated steering notices awaiting user approval for \`--sync-steering\` (use \`;\` rather than \`&&\` when chaining commands in Windows PowerShell).

<!-- okf-steering-version: ${targetVersion} -->`;
}

function inspectAndSyncSteeringFile(filePath, workspaceRoot, bundleRoot, targetVersion, dryRun = false, options = {}) {
  if (!fs.existsSync(filePath)) return { exists: false, outdated: false, updated: false };
  const rawContent = fs.readFileSync(filePath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  let content = rawContent.replace(/\r\n/g, '\n');

  // Check if file is related to OKF
  const isOkfRelated = content.includes('Knowledge Bundle') ||
                       content.includes('okf-maintain') ||
                       content.includes('okf-steering-version') ||
                       content.includes('Open Knowledge Format');
  if (!isOkfRelated) return { exists: true, outdated: false, updated: false };

  const versionMatch = content.match(/<!-- okf-steering-version:\s*([0-9.]+)\s*-->/);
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
  if (platform === 'win32' && /\bnode\s+~\//.test(content)) {
    isOutdated = true;
  }

  if (!isOutdated) {
    return { exists: true, outdated: false, updated: false };
  }

  if (dryRun) {
    return { exists: true, outdated: true, updated: false };
  }

  const bundleRel = path.relative(workspaceRoot, bundleRoot).replace(/\\/g, '/') || '.';
  const newBlock = buildSteeringDirectivesBlock(bundleRel, targetVersion, resolveSkillsBase(workspaceRoot, options));

  let newContent = content;
  const startRegex = /(## (?:⚡ )?Pre-Work Grounding Gate[\s\S]*?|## (?:⚡ )?Pre-Completion Verification Gate[\s\S]*?|## (?:📂 )?Knowledge Bundle \/ OKF[\s\S]*?)(?:<!-- okf-steering-version:\s*[0-9.]+\s*-->)/;

  if (startRegex.test(content)) {
    newContent = content.replace(startRegex, newBlock);
  } else if (content.includes('<!-- okf-steering-version:')) {
    newContent = content.replace(/(?:## (?:📂 )?Knowledge Bundle[\s\S]*?)?<!-- okf-steering-version:\s*[0-9.]+\s*-->/, newBlock);
  } else if (content.includes('## Knowledge Bundle / OKF')) {
    const idx = content.indexOf('## Knowledge Bundle / OKF');
    newContent = content.slice(0, idx).trimEnd() + '\n\n' + newBlock + '\n';
  } else {
    newContent = content.trimEnd() + '\n\n' + newBlock + '\n';
  }

  fs.writeFileSync(filePath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return { exists: true, outdated: true, updated: true };
}

module.exports = {
  TARGET_STEERING_VERSION,
  compareVersions,
  resolveSkillsBase,
  buildSteeringDirectivesBlock,
  inspectAndSyncSteeringFile
};
