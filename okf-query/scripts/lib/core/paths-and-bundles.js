'use strict';

const fs = require('fs');
const path = require('path');

function stripTrailingSep(p) {
  if (!p || typeof p !== 'string') return p;
  const norm = path.normalize(p);
  const root = path.parse(norm).root;
  if (norm === root) return norm;
  return norm.replace(/[\\/]+$/, '');
}

function resolveResourceLocalPath(resourceUri, workspaceRoot, bundleRoot = null) {
  if (!resourceUri || typeof resourceUri !== 'string') return null;
  const trimmed = resourceUri.trim();
  if (!trimmed) return null;
  // Ignore non-file:// URI schemes (https://, bigquery://, gs://, git:323eae6:..., urn:..., etc.)
  if (/^(?!file:\/\/)[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(trimmed)) return null;
  if (/^(?!file:)[a-zA-Z][a-zA-Z0-9+.-]+:/i.test(trimmed)) return null;
  // Ignore scope descriptors (§5.1, e.g. "all queries in BigQuery project X" or "src/ (excluding tests/)")
  if (/\s+\((?:excluding|including)\b/i.test(trimmed)) return null;
  if (!/^file:\/\//i.test(trimmed) && /\s/.test(trimmed) && !/[\/\\]/.test(trimmed)) return null;

  const isFileUri = /^file:\/\//i.test(trimmed);
  let localPath = trimmed.replace(/^file:\/\/\/?/, '').replace(/[?#].*$/, '');
  if (/%[0-9A-Fa-f]{2}/.test(localPath)) {
    try {
      localPath = decodeURIComponent(localPath);
    } catch (e) {}
  }
  if (!isFileUri && localPath.startsWith('/') && bundleRoot) {
    const bundleCandidate = stripTrailingSep(path.join(bundleRoot, localPath.slice(1)));
    if (fs.existsSync(bundleCandidate)) return bundleCandidate;
    const workspaceCandidate = stripTrailingSep(path.join(workspaceRoot, localPath.slice(1)));
    if (fs.existsSync(workspaceCandidate)) return workspaceCandidate;
  }
  if (path.isAbsolute(localPath)) {
    const absNorm = stripTrailingSep(localPath);
    if (fs.existsSync(absNorm)) return absNorm;
    const stripped = localPath.replace(/^[\/\\]+/, '');
    const relCandidate = stripTrailingSep(path.join(workspaceRoot, stripped));
    if (fs.existsSync(relCandidate)) return relCandidate;
    return absNorm;
  }
  if (bundleRoot) {
    const bundleRelCandidate = stripTrailingSep(path.join(bundleRoot, localPath));
    if (fs.existsSync(bundleRelCandidate) && !fs.existsSync(path.join(workspaceRoot, localPath))) {
      return bundleRelCandidate;
    }
  }
  return stripTrailingSep(path.join(workspaceRoot, localPath));
}

const LOG_ARCHIVE_NAME_RE = /^log-\d{4}(?:-\d{2})?\.md$/i;

function isLogArchiveFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  const absFile = path.resolve(filePath);
  const absArchive = path.resolve(bundleRoot, 'archive');
  if (!absFile.toLowerCase().startsWith(absArchive.toLowerCase() + path.sep)) return false;
  const rel = path.relative(absArchive, absFile).replace(/\\/g, '/');
  return !rel.includes('/') && LOG_ARCHIVE_NAME_RE.test(rel);
}

function isReservedBundleFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  if (isLogArchiveFile(filePath, bundleRoot)) return true;
  const absFile = path.resolve(filePath).toLowerCase();
  const absBundle = path.resolve(bundleRoot).toLowerCase();
  if (!absFile.startsWith(absBundle + path.sep)) return false;
  const base = path.basename(absFile);
  return base === 'log.md' || base === 'index.md' || base === 'viz.html';
}

function collectConceptResourceUris(fm) {
  const uris = [];
  if (!fm) return uris;
  if (fm.resource) uris.push(fm.resource);
  if (Array.isArray(fm.sources)) {
    for (const src of fm.sources) {
      const rawResource = typeof src === 'string' ? src : (src && src.resource);
      if (rawResource) uris.push(rawResource);
    }
  }
  if (fm.computation) uris.push(fm.computation);
  if (fm.executor && fm.executor.resource) uris.push(fm.executor.resource);
  if (fm.attester && fm.attester.resource) uris.push(fm.attester.resource);
  return uris;
}

const ROOT_HYGIENE_FILES = new Set([
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig',
  '.nvmrc', '.node-version', '.npmrc', '.yarnrc', '.yarnrc.yml',
  '.prettierignore', '.eslintignore', '.dockerignore', '.stylelintignore',
  'license', 'license.md', 'license.txt', 'skills-lock.json',
  'agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', '.clinerules'
]);

const PLANNING_OR_SCRATCH_RE = /(?:^|\/)(?:docs\/superpowers|\.(?:superpowers|agents|claude|gemini|scratch)|scratch|scratchpad)\//i;
const OS_TEMP_PATH_RE = /(?:^|\/)(?:AppData\/Local\/Temp|private\/tmp|var\/folders)\//i;

function isRootHygieneFile(filePath, workspaceRoot = null) {
  if (!filePath || typeof filePath !== 'string') return false;
  const raw = filePath.trim();
  if (!raw) return false;
  const isAbsLike = path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw);
  if (workspaceRoot && isAbsLike) {
    const rel = path.relative(path.resolve(workspaceRoot), path.resolve(raw));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      return true;
    }
    const relNorm = rel.replace(/\\/g, '/');
    if (PLANNING_OR_SCRATCH_RE.test(relNorm)) return true;
    return ROOT_HYGIENE_FILES.has(path.basename(relNorm).toLowerCase());
  }
  const cleaned = raw.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!cleaned) return false;
  if (PLANNING_OR_SCRATCH_RE.test(cleaned)) return true;
  if (!workspaceRoot && (OS_TEMP_PATH_RE.test(cleaned) || /^\/tmp\//i.test(raw.replace(/\\/g, '/')))) {
    return true;
  }
  const base = path.basename(cleaned).toLowerCase();
  return ROOT_HYGIENE_FILES.has(base);
}

function isOkfBundleDir(dirPath) {
  const idx = path.join(dirPath, 'index.md');
  if (!fs.existsSync(idx)) return false;
  try {
    const head = fs.readFileSync(idx, 'utf8').slice(0, 2000);
    const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    return !!(m && /^okf_version\s*:/m.test(m[1]));
  } catch (e) {
    return false;
  }
}

/**
 * Resolve { workspaceRoot, bundleRoot } from CLI flags, positional arguments, or default bundle paths.
 */
function resolveWorkspaceAndBundle(args = [], options = {}) {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const flags = Array.isArray(options.flags) && options.flags.length > 0 ? options.flags : ['--bundle'];
  const allowPositional = options.allowPositional !== false;
  const valueFlags = options.valueFlags instanceof Set
    ? options.valueFlags
    : new Set(Array.isArray(options.valueFlags) ? options.valueFlags : ['--bundle', '--telemetry']);
  const positionalDisabledFlags = Array.isArray(options.positionalDisabledFlags) ? options.positionalDisabledFlags : [];

  let rawBundleArg = null;
  for (const flag of flags) {
    const idx = args.indexOf(flag);
    if (idx !== -1 && args[idx + 1] !== undefined) {
      rawBundleArg = args[idx + 1];
      break;
    }
  }

  const positionalDisabled = positionalDisabledFlags.some(f => args.includes(f));
  if (!rawBundleArg && allowPositional && !positionalDisabled) {
    for (let i = 0; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i++;
        continue;
      }
      if (!args[i].startsWith('-')) {
        rawBundleArg = args[i];
        break;
      }
    }
  }

  if (rawBundleArg) {
    const candidate = path.resolve(cwd, rawBundleArg);
    let bundleRoot = candidate;
    if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'docs', 'okf'))) {
      bundleRoot = path.join(candidate, 'docs', 'okf');
    } else if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'okf'))) {
      bundleRoot = path.join(candidate, 'okf');
    }
    if (fs.existsSync(bundleRoot)) {
      const parentDir = path.dirname(bundleRoot);
      const derivedRoot = path.basename(parentDir).toLowerCase() === 'docs'
        ? path.dirname(parentDir)
        : parentDir;
      return { workspaceRoot: derivedRoot, bundleRoot };
    }
    return { workspaceRoot: cwd, bundleRoot };
  }

  let bundleRoot = path.join(cwd, 'docs', 'okf');
  if (!fs.existsSync(bundleRoot)) {
    bundleRoot = path.join(cwd, 'okf');
  }
  return { workspaceRoot: cwd, bundleRoot };
}

module.exports = {
  resolveWorkspaceAndBundle,
  resolveResourceLocalPath,
  stripTrailingSep,
  isLogArchiveFile,
  isReservedBundleFile,
  collectConceptResourceUris,
  ROOT_HYGIENE_FILES,
  PLANNING_OR_SCRATCH_RE,
  OS_TEMP_PATH_RE,
  isRootHygieneFile,
  isOkfBundleDir
};
