'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const {
  REPO_ROOT,
  SCRIPTS,
  createTempDir,
  initGitRepo,
  cleanupDir
} = require('./helpers.js');

const { checkRepositoryJs } = require(SCRIPTS.checkJs);

test('scripts/check-js.js passes on repo and catches syntax, require, conflict, debugger, and skill-boundary violations', () => {
  const repoResult = checkRepositoryJs({ rootDir: REPO_ROOT });
  assert.equal(repoResult.success, true, `Expected 0 JS errors on repo, got: ${JSON.stringify(repoResult.errors)}`);
  assert.ok(repoResult.filesChecked >= 25, 'Expected check-js.js to inspect repository JS files');

  const tmp = createTempDir('okf-check-js-');
  try {
    fs.mkdirSync(path.join(tmp, 'okf-maintain', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'okf-lint', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'okf-lint', 'scripts', 'helper.js'), 'module.exports = 1;\n', 'utf8');

    // 1. Syntax error
    fs.writeFileSync(path.join(tmp, 'bad-syntax.js'), 'const x = (;\n', 'utf8');
    // 2. Unresolved local require
    fs.writeFileSync(path.join(tmp, 'bad-require.js'), "const m = require('./does-not-exist.js');\n", 'utf8');
    // 3. Merge conflict marker
    const conflictMarkerStart = '<'.repeat(7) + ' HEAD';
    const conflictMarkerMid = '='.repeat(7);
    const conflictMarkerEnd = '>'.repeat(7) + ' branch';
    fs.writeFileSync(
      path.join(tmp, 'conflict.js'),
      `const a = 1;\n${conflictMarkerStart}\nconst b = 2;\n${conflictMarkerMid}\nconst b = 3;\n${conflictMarkerEnd}\n`,
      'utf8'
    );
    // 4. Stray debugger statement
    fs.writeFileSync(path.join(tmp, 'dbg.js'), 'function f() {\n  debugger;\n}\n', 'utf8');
    // 5. Cross-skill boundary escape
    fs.writeFileSync(
      path.join(tmp, 'okf-maintain', 'scripts', 'escape.js'),
      "const lint = require('../../okf-lint/scripts/helper.js');\nmodule.exports = lint;\n",
      'utf8'
    );

    const bad = checkRepositoryJs({ rootDir: tmp });
    assert.equal(bad.success, false, 'check-js.js must fail on synthetic errors');
    const rules = new Set(bad.errors.map(e => e.rule));
    assert.ok(rules.has('syntax'), 'must detect syntax error');
    assert.ok(rules.has('unresolved-require'), 'must detect unresolved relative require');
    assert.ok(rules.has('merge-conflict'), 'must detect merge conflict markers');
    assert.ok(rules.has('debugger'), 'must detect stray debugger statement');
    assert.ok(rules.has('skill-boundary'), 'must detect cross-skill static require escape');
  } finally {
    cleanupDir(tmp);
  }
});

test('okf-maintain --rotate-log rotates log.md idempotently and integrates with okf-lint and okf-query', () => {
  const tmp = createTempDir('okf-log-rotate-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.writeFileSync(path.join(bundleRoot, 'index.md'), '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Alpha](concepts/alpha.md)\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'alpha.md'),
      '---\ntype: Service\ntitle: Alpha Service\ndescription: Test service.\ngenerated:\n  by: human:tester\n  at: 2026-12-20T00:00:00Z\n---\n\n# Alpha\n',
      'utf8'
    );

    const pad = 'x'.repeat(2500);
    const logLines = [
      '# Change Log',
      '',
      'Newest changes recorded chronologically.',
      '',
      '## 2026-12-20',
      `- Latest December entry ${pad.slice(0, 100)}.`,
      '',
      '## 2026-12-15',
      `- Mid December entry ${pad}.`,
      '',
      '## 2026-11-28',
      `- Late November entry ${pad}.`,
      '',
      '## 2026-10-12',
      `- October entry ${pad}.`,
      ''
    ].join('\n');
    const logPath = path.join(bundleRoot, 'log.md');
    fs.writeFileSync(logPath, logLines, 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    // Dry-run check must not mutate files
    const checkRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--rotate-log', '--keep-dates', '2', '--max-kb', '1', '--check', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(checkRes.rotated, true);
    assert.equal(checkRes.checkOnly, true);
    assert.equal(checkRes.archivedDates, 2);
    assert.equal(checkRes.keptDates, 2);
    assert.equal(fs.existsSync(path.join(bundleRoot, 'archive')), false, '--check must not create archive/');

    // Actual rotation
    const rotRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--rotate-log', '--keep-dates', '2', '--max-kb', '1', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(rotRes.rotated, true);
    assert.ok(rotRes.afterBytes < rotRes.beforeBytes, 'active log.md must shrink after rotation');
    assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'log-2026-11.md')));
    assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'log-2026-10.md')));
    const novArchive = fs.readFileSync(path.join(bundleRoot, 'archive', 'log-2026-11.md'), 'utf8');
    assert.ok(novArchive.includes('Late November entry'));
    const activeLog = fs.readFileSync(logPath, 'utf8');
    assert.ok(activeLog.includes('Latest December entry'));
    assert.ok(!activeLog.includes('October entry'));
    assert.ok(activeLog.includes('archive/log-2026-11.md'));

    // Re-run must be idempotent (nothing more to archive)
    const rerunRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--rotate-log', '--keep-dates', '2', '--max-kb', '1', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(rerunRes.rotated, false);

    // okf-lint --drift must pass cleanly with archive/log-*.md present
    const lintRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.lint, '--drift', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(lintRes.errors.length, 0, `Unexpected lint errors: ${JSON.stringify(lintRes.errors)}`);
    assert.equal(lintRes.warnings.length, 0, `Unexpected lint warnings: ${JSON.stringify(lintRes.warnings)}`);

    // okf-query --log must still return active recent entries
    const queryLogOut = execFileSync(process.execPath, [SCRIPTS.query, '--log', '2'], {
      cwd: tmp,
      encoding: 'utf8'
    });
    assert.ok(queryLogOut.includes('Latest December entry'));
    assert.ok(queryLogOut.includes('Mid December entry'));
  } finally {
    cleanupDir(tmp);
  }
});

test('install.ps1 validates -Ref/-Sha256 and verifies archive checksums on non-main folders', { skip: process.platform !== 'win32' }, () => {
  const tmp = createTempDir('okf-install-ps1-');
  try {
    const installPs1 = path.join(REPO_ROOT, 'install.ps1');
    const pkgSrc = path.join(tmp, 'okf-skills-1.9.5');
    for (const s of ['okf', 'okf-maintain', 'okf-visualize', 'okf-wayfinder', 'okf-lint', 'okf-query', 'okf-learn']) {
      const dir = path.join(pkgSrc, s);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${s}\n---\n`, 'utf8');
    }
    const zipPath = path.join(tmp, 'okf-skills-1.9.5.zip');
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `Compress-Archive -Path '${pkgSrc}' -DestinationPath '${zipPath}' -Force`],
      { stdio: 'pipe' }
    );
    const zipHash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
    const wrongHash = '0'.repeat(64);
    const fileUrl = pathToFileURL(zipPath).href;
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });

    // Invalid -Ref rejected
    const badRef = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installPs1, '-Agent', 'Antigravity', '-Ref', '../bad'], {
      encoding: 'utf8'
    });
    assert.notEqual(badRef.status, 0, 'install.ps1 must reject invalid -Ref');

    // Invalid -Sha256 rejected
    const badShaFmt = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installPs1, '-Agent', 'Antigravity', '-Sha256', 'not-hex'], {
      encoding: 'utf8'
    });
    assert.notEqual(badShaFmt.status, 0, 'install.ps1 must reject malformed -Sha256');

    // Copy install.ps1 to tmp so $isLocal is false and archive download path executes
    const standalonePs1 = path.join(tmp, 'install.ps1');
    fs.copyFileSync(installPs1, standalonePs1);

    // Mismatched SHA-256 fails before extraction
    const mismatch = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', standalonePs1, '-Agent', 'Antigravity', '-Ref', 'v1.9.5', '-Sha256', wrongHash],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OKF_SKILLS_ARCHIVE_URL: fileUrl }
      }
    );
    assert.notEqual(mismatch.status, 0, 'install.ps1 must fail on SHA-256 mismatch');
    assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'okf', 'SKILL.md')), false);

    // Valid SHA-256 installs from non-main extracted folder name (okf-skills-1.9.5)
    const ok = spawnSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', standalonePs1, '-Agent', 'Antigravity', '-Ref', 'v1.9.5', '-Sha256', zipHash],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, OKF_SKILLS_ARCHIVE_URL: fileUrl }
      }
    );
    assert.equal(ok.status, 0, `install.ps1 valid checksum failed:\n${ok.stdout}\n${ok.stderr}`);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'okf', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'okf-learn', 'SKILL.md')), true);
  } finally {
    cleanupDir(tmp);
  }
});

test('install.sh validates --ref/--sha256, documents flags in --help, and verifies tarball checksums', () => {
  const gitBash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : null;
  const bashBin = (gitBash && fs.existsSync(gitBash)) ? gitBash : 'bash';
  const bashProbe = spawnSync(bashBin, ['--version'], { encoding: 'utf8' });
  if (bashProbe.status !== 0) {
    return; // bash unavailable
  }

  const installSh = path.join(REPO_ROOT, 'install.sh');
  const helpOut = spawnSync(bashBin, [installSh.replace(/\\/g, '/'), '--help'], { encoding: 'utf8' });
  if (process.platform === 'win32' && helpOut.status === 127) {
    return; // WSL stub bash cannot read Windows paths directly
  }
  assert.equal(helpOut.status, 0);
  assert.ok(helpOut.stdout.includes('--ref'), 'install.sh --help must document --ref');
  assert.ok(helpOut.stdout.includes('--sha256'), 'install.sh --help must document --sha256');

  const badRef = spawnSync(bashBin, [installSh.replace(/\\/g, '/'), '--agent', 'Antigravity', '--ref', '../bad'], { encoding: 'utf8' });
  assert.notEqual(badRef.status, 0, 'install.sh must reject invalid --ref');

  const badSha = spawnSync(bashBin, [installSh.replace(/\\/g, '/'), '--agent', 'Antigravity', '--sha256', 'not-hex'], { encoding: 'utf8' });
  assert.notEqual(badSha.status, 0, 'install.sh must reject malformed --sha256');

  const hasTarAndSha = spawnSync(bashBin, ['-c', 'command -v tar >/dev/null && command -v curl >/dev/null && (command -v sha256sum >/dev/null || command -v shasum >/dev/null)'], { encoding: 'utf8' }).status === 0;
  if (!hasTarAndSha) return;

  const tmp = createTempDir('okf-install-sh-');
  try {
    const pkgSrc = path.join(tmp, 'okf-skills-1.9.5');
    for (const s of ['okf', 'okf-maintain', 'okf-visualize', 'okf-wayfinder', 'okf-lint', 'okf-query', 'okf-learn']) {
      const dir = path.join(pkgSrc, s);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${s}\n---\n`, 'utf8');
    }
    const tarPath = path.join(tmp, 'okf-skills-1.9.5.tar.gz');
    const tarRes = spawnSync(bashBin, ['-c', `tar -czf "${tarPath.replace(/\\/g, '/')}" -C "${tmp.replace(/\\/g, '/')}" okf-skills-1.9.5`], { encoding: 'utf8' });
    if (tarRes.status !== 0) return;

    const tarHash = crypto.createHash('sha256').update(fs.readFileSync(tarPath)).digest('hex');
    const wrongHash = '0'.repeat(64);
    const fileUrl = pathToFileURL(tarPath).href;
    const standaloneSh = path.join(tmp, 'install.sh');
    fs.copyFileSync(installSh, standaloneSh);
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });

    const mismatch = spawnSync(bashBin, [standaloneSh.replace(/\\/g, '/'), '--agent', 'Antigravity', '--ref', 'v1.9.5', '--sha256', wrongHash], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, OKF_SKILLS_ARCHIVE_URL: fileUrl }
    });
    assert.notEqual(mismatch.status, 0, 'install.sh must fail on SHA-256 mismatch');
    assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'okf', 'SKILL.md')), false);

    const ok = spawnSync(bashBin, [standaloneSh.replace(/\\/g, '/'), '--agent', 'Antigravity', '--ref', 'v1.9.5', '--sha256', tarHash], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, OKF_SKILLS_ARCHIVE_URL: fileUrl }
    });
    assert.equal(ok.status, 0, `install.sh valid checksum failed:\n${ok.stdout}\n${ok.stderr}`);
    assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'okf', 'SKILL.md')), true);
  } finally {
    cleanupDir(tmp);
  }
});
