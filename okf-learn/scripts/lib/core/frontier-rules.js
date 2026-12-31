'use strict';

const fs = require('fs');
const path = require('path');

const IGNORED_FRONTIER_EXTENSIONS = new Set([
  '.pyc', '.pyo', '.pyd', '.dll', '.exe', '.so', '.dylib',
  '.class', '.o', '.obj', '.a', '.lib', '.pdb',
  '.bin', '.rdb', '.elf', '.hex', '.uf2', '.map',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico', '.bmp', '.tiff', '.avif',
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.mp3', '.wav', '.ogg',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.pkpass',
  '.msi', '.msp', '.msu', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.ipa', '.nupkg', '.snupkg', '.whl', '.jar', '.war', '.ear',
  '.csproj', '.vbproj', '.fsproj', '.vcxproj', '.vdproj', '.sln', '.suo', '.user', '.resx', '.filters'
]);

const IGNORED_FRONTIER_FILES = new Set([
  'skills-lock.json', '.gitignore', 'license', 'readme.md',
  'agents.md', 'claude.md', 'gemini.md',
  '.cursorrules', '.windsurfrules', '.clinerules',
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'cargo.lock', 'poetry.lock', 'composer.lock', 'gemfile.lock',
  'assemblyinfo.cs', 'assemblyinfo.vb', 'globalassemblyinfo.cs'
]);

const IGNORED_FRONTIER_DIRS = new Set([
  '.git', 'node_modules', '.agents', '.claude', '.gemini', 'agent', 'docs',
  'tmp', 'temp', 'scratch', '.scratch', '.idea', '.vscode', '.superpowers', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv',
  'dist', 'build', 'coverage', '.next', 'target', 'bin', 'obj',
  'Debug', 'Release', '.nuget', 'conductor', '.conductor', '.cursor', '.windsurf', '.cline'
]);

function isBoilerplateFrontierFile(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  return (
    /\.(?:designer\.(?:cs|vb)|g(?:\.i)?\.cs|generated\.(?:cs|ts|js|dart)|pb\.go)$/i.test(norm) ||
    /_pb2\.py$/i.test(norm)
  );
}

function isHashedBuildAsset(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (/\.bundle\.(?:js|css)$/i.test(norm) || /\.min\.(?:js|css)$/i.test(norm)) return true;
  const m = norm.match(/(?:^|\/)assets\/([a-zA-Z0-9_.-]+?)-([a-zA-Z0-9_-]{8,})(\.(?:js|mjs|cjs|css))$/i);
  if (!m) return false;
  const hash = m[2];
  return /\d/.test(hash) || (/[a-z]/.test(hash) && /[A-Z]/.test(hash));
}

function compileGitignorePattern(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line || line.startsWith('#') || line.startsWith('!')) return null;

  const isAnchored = line.startsWith('/');
  const isDirOnly = line.endsWith('/');
  let body = line;
  if (isAnchored) body = body.slice(1);
  if (isDirOnly) body = body.slice(0, -1);
  if (!body) return null;

  let regexBody = '';
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) {
      regexBody += body[i + 1].replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (body[i + 1] === '*') {
        if (body[i + 2] === '/') {
          regexBody += '(?:[^/]+/)*';
          i += 3;
          continue;
        }
        regexBody += '.*';
        i += 2;
        continue;
      }
      regexBody += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexBody += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const closeIdx = body.indexOf(']', i + 1);
      if (closeIdx !== -1 && closeIdx > i + 1) {
        let inner = body.slice(i + 1, closeIdx);
        if (inner.startsWith('!')) inner = '^' + inner.slice(1);
        regexBody += '[' + inner + ']';
        i = closeIdx + 1;
        continue;
      }
      regexBody += '\\[';
      i += 1;
      continue;
    }
    if (/[-\\^$+?.()|{}]/.test(ch) || ch === ']') {
      regexBody += '\\' + ch;
    } else {
      regexBody += ch;
    }
    i += 1;
  }

  const prefix = isAnchored ? '^' : '(?:^|/)';
  const suffix = '(?:$|/.*$)';
  try {
    return new RegExp(prefix + regexBody + suffix);
  } catch (e) {
    return null;
  }
}

function loadGitignorePatterns(workspaceRoot) {
  const patterns = [];
  const dirsToCheck = [];
  let curr = path.resolve(workspaceRoot);
  while (curr) {
    dirsToCheck.push(curr);
    if (fs.existsSync(path.join(curr, '.git'))) break;
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  for (const dir of dirsToCheck) {
    const gitignorePath = path.join(dir, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      try {
        const content = fs.readFileSync(gitignorePath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (const line of lines) {
          const compiled = compileGitignorePattern(line);
          if (compiled) patterns.push(compiled);
        }
      } catch (e) {}
    }
  }
  return patterns;
}

function isCoveredByResource(relPath, fullPath, documentedResources) {
  const normRel = relPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (
    documentedResources.has(path.normalize(fullPath)) ||
    documentedResources.has(normRel) ||
    documentedResources.has(path.resolve(fullPath).toLowerCase())
  ) {
    return true;
  }
  const parts = normRel.split('/');
  for (let i = 1; i < parts.length; i++) {
    if (documentedResources.has(parts.slice(0, i).join('/'))) return true;
  }
  return false;
}

module.exports = {
  IGNORED_FRONTIER_EXTENSIONS,
  IGNORED_FRONTIER_FILES,
  IGNORED_FRONTIER_DIRS,
  isBoilerplateFrontierFile,
  isHashedBuildAsset,
  compileGitignorePattern,
  loadGitignorePatterns,
  isCoveredByResource
};
