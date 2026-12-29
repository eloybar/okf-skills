#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const SKILL_DIRS = new Set([
  'okf',
  'okf-wayfinder',
  'okf-query',
  'okf-lint',
  'okf-maintain',
  'okf-visualize',
  'okf-learn'
]);
const WALK_EXCLUDE = new Set(['.git', 'node_modules', '.claude', '.agents', 'agent', 'okf-skills']);

function printHelp() {
  console.log(`
OKF Static JS Safety Check
Usage: node scripts/check-js.js [options]

Checks all repository .js files for:
  1. CommonJS syntax validity (vm.Script compilation)
  2. Unresolved Git merge conflict markers and stray debugger; statements
  3. Static local require() path integrity and standalone skill boundaries

Options:
  --root <dir>   Override repository root to check (default: repo root)
  --json         Emit structured JSON output
  -h, --help     Show this help message and exit
`);
}

function walkJsFiles(rootDir, currentDir = rootDir, out = []) {
  if (!fs.existsSync(currentDir)) return out;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (WALK_EXCLUDE.has(entry.name)) continue;
      walkJsFiles(rootDir, path.join(currentDir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(path.relative(rootDir, path.join(currentDir, entry.name)).replace(/\\/g, '/'));
    }
  }
  return out;
}

function discoverJsFiles(rootDir = DEFAULT_ROOT) {
  try {
    const out = execFileSync('git', ['ls-files', '*.js', '**/*.js'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const files = out
      .split(/\r?\n/)
      .map(s => s.trim().replace(/\\/g, '/'))
      .filter(f => f && f.endsWith('.js') && fs.existsSync(path.join(rootDir, f)));
    if (files.length > 0) {
      return Array.from(new Set(files)).sort();
    }
  } catch (e) {
    if (process.env.OKF_DEBUG === '1') {
      process.stderr.write(`[okf-debug:check-js-discover] ${e.message}\n`);
    }
  }
  return walkJsFiles(rootDir).sort();
}

function stripCommentsPreserveLines(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      if (ch === '\n') out += '\n';
      i++;
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;

    out += ch;
    i++;
  }

  return out;
}

function stripStringsAndCommentsPreserveLines(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      if (ch === '\n') out += '\n';
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === '\\' && next !== undefined) {
        if (next === '\n') out += '\n';
        i += 2;
        continue;
      }
      if (ch === '\n') out += '\n';
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && next !== undefined) {
        if (next === '\n') out += '\n';
        i += 2;
        continue;
      }
      if (ch === '\n') out += '\n';
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\' && next !== undefined) {
        if (next === '\n') out += '\n';
        i += 2;
        continue;
      }
      if (ch === '\n') out += '\n';
      if (ch === '`') inTemplate = false;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ' ';
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ' ';
      i++;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      out += ' ';
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function resolveLocalRequire(fromFileAbs, specifier) {
  const base = path.resolve(path.dirname(fromFileAbs), specifier);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.json`,
    path.join(base, 'index.js')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c;
    }
  }
  return null;
}

function isTestFile(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  return norm.startsWith('scripts/tests/') || /^scripts\/test-[^/]+\.js$/.test(norm);
}

function checkJsFile(fileAbs, rootDir = DEFAULT_ROOT) {
  const errors = [];
  const relPath = path.relative(rootDir, fileAbs).replace(/\\/g, '/');
  const raw = fs.readFileSync(fileAbs, 'utf8');

  // 1. Unresolved Git merge conflict markers (check before syntax so conflicts report root cause)
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^<{7}\s/.test(line) || /^={7}$/.test(line) || /^>{7}\s/.test(line)) {
      errors.push({
        file: relPath,
        line: i + 1,
        rule: 'merge-conflict',
        message: `Unresolved merge conflict marker: ${line.slice(0, 40)}`
      });
    }
  }

  // 2. CommonJS syntax check via vm.Script (strip leading shebang if present)
  const compilable = raw.startsWith('#!') ? raw.replace(/^#![^\r\n]*/, '') : raw;
  const isBrowserStatic = /(?:^|\/)static\/[^/]+\.js$/.test(relPath);
  try {
    const wrapped = isBrowserStatic
      ? compilable
      : `(function (exports, require, module, __filename, __dirname) {\n${compilable}\n});`;
    new vm.Script(wrapped, { filename: relPath });
  } catch (err) {
    errors.push({
      file: relPath,
      rule: 'syntax',
      message: err.message
    });
    return errors;
  }

  // 3. Stray debugger; statements (outside comments and strings)
  const codeOnly = stripStringsAndCommentsPreserveLines(raw);
  const codeLines = codeOnly.split(/\r?\n/);
  for (let i = 0; i < codeLines.length; i++) {
    if (/(?:^|[;{}()\s])debugger\s*(?:;|$)/.test(codeLines[i])) {
      errors.push({
        file: relPath,
        line: i + 1,
        rule: 'debugger',
        message: 'Stray debugger statement found.'
      });
    }
  }

  // 4. Static local require() integrity & standalone skill boundary check (non-test files only)
  if (!isTestFile(relPath)) {
    const noComments = stripCommentsPreserveLines(raw);
    const reqRe = /\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
    const parts = relPath.split('/');
    const skillName = parts.length >= 2 && parts[1] === 'scripts' && SKILL_DIRS.has(parts[0])
      ? parts[0]
      : null;
    const skillRoot = skillName ? path.resolve(rootDir, skillName) : null;

    let match;
    while ((match = reqRe.exec(noComments)) !== null) {
      const specifier = match[2];
      const lineNum = noComments.slice(0, match.index).split('\n').length;
      const resolved = resolveLocalRequire(fileAbs, specifier);
      if (!resolved) {
        errors.push({
          file: relPath,
          line: lineNum,
          rule: 'unresolved-require',
          message: `Static relative require('${specifier}') does not resolve to an existing file.`
        });
        continue;
      }
      if (skillRoot) {
        const normSkill = path.resolve(skillRoot) + path.sep;
        const normResolved = path.resolve(resolved);
        if (normResolved !== path.resolve(skillRoot) && !normResolved.startsWith(normSkill)) {
          errors.push({
            file: relPath,
            line: lineNum,
            rule: 'skill-boundary',
            message: `Standalone skill violation: require('${specifier}') escapes '${skillName}/' -> '${path.relative(rootDir, resolved).replace(/\\/g, '/')}'.`
          });
        }
      }
    }
  }

  return errors;
}

function checkRepositoryJs(options = {}) {
  const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
  const files = Array.isArray(options.files) ? options.files : discoverJsFiles(rootDir);
  const errors = [];

  for (const rel of files) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    errors.push(...checkJsFile(abs, rootDir));
  }

  return {
    success: errors.length === 0,
    rootDir,
    filesChecked: files.length,
    errors
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const isJson = args.includes('--json');
  const rootIdx = args.indexOf('--root');
  const rootDir = (rootIdx !== -1 && args[rootIdx + 1]) ? path.resolve(args[rootIdx + 1]) : DEFAULT_ROOT;

  const result = checkRepositoryJs({ rootDir });
  if (isJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.success) {
    console.log(`✓ Static JS check passed (${result.filesChecked} file(s), 0 errors).`);
  } else {
    console.error(`✗ Static JS check failed (${result.errors.length} error(s) across ${result.filesChecked} file(s)):`);
    for (const err of result.errors) {
      const loc = err.line ? `${err.file}:${err.line}` : err.file;
      console.error(`  [${err.rule}] ${loc}: ${err.message}`);
    }
  }
  process.exit(result.success ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  checkRepositoryJs,
  checkJsFile,
  discoverJsFiles
};
