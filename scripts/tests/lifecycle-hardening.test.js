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

test('okf-maintain --install-hooks installs idempotently, preserves custom configs, guards custom git hooks, and supports user scope', () => {
  const tmp = createTempDir('okf-install-hooks-');
  const tmpHome = createTempDir('okf-install-hooks-home-');
  try {
    initGitRepo(tmp, 'main');

    // 1. Dry-run --check creates nothing
    const checkRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'all', '--check', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(checkRes.success, true);
    assert.equal(checkRes.checkOnly, true);
    assert.equal(checkRes.results.every(r => r.status === 'would_install'), true);
    assert.equal(fs.existsSync(path.join(tmp, '.githooks', 'pre-commit')), false);
    assert.equal(fs.existsSync(path.join(tmp, '.claude', 'settings.json')), false);
    assert.equal(fs.existsSync(path.join(tmp, '.agents', 'hooks.json')), false);

    // 2. Seed pre-existing custom configs before real install
    fs.mkdirSync(path.join(tmp, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: { allow: ['Read'] },
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo custom-bash-hook' }] }]
        }
      }, null, 2),
      'utf8'
    );
    fs.mkdirSync(path.join(tmp, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.agents', 'hooks.json'),
      JSON.stringify({
        'custom-guard': { PreInvocation: [{ type: 'command', command: 'echo custom-ag-hook' }] }
      }, null, 2),
      'utf8'
    );

    // 3. Install all hooks at project scope
    const instRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'all', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(instRes.success, true);
    assert.equal(instRes.results.every(r => r.status === 'installed'), true);

    const preCommitPath = path.join(tmp, '.githooks', 'pre-commit');
    const preCommitText = fs.readFileSync(preCommitPath, 'utf8');
    assert.equal(preCommitText.includes('\r\n'), false, 'Installed pre-commit hook must use pure LF');
    const hooksPath = execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
      cwd: tmp,
      encoding: 'utf8'
    }).trim();
    assert.equal(hooksPath, '.githooks');

    const claudeCfg = JSON.parse(fs.readFileSync(path.join(tmp, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(claudeCfg.permissions, { allow: ['Read'] });
    assert.equal(claudeCfg.hooks.SessionStart.length, 1);
    assert.equal(claudeCfg.hooks.PreToolUse.length, 2, 'Custom Bash hook must be preserved alongside OKF hook');
    assert.equal(claudeCfg.hooks.PreToolUse[0].matcher, 'Bash');
    assert.equal(claudeCfg.hooks.Stop.length, 1);

    const agCfg = JSON.parse(fs.readFileSync(path.join(tmp, '.agents', 'hooks.json'), 'utf8'));
    assert.ok(agCfg['custom-guard'], 'Custom Antigravity hook must be preserved');
    assert.ok(agCfg['okf-enforcement'], 'OKF Antigravity hook must be installed');
    assert.equal(Array.isArray(agCfg['okf-enforcement'].SessionStart), true);
    assert.equal(agCfg['okf-enforcement'].SessionStart.every(h => typeof h.command === 'string' && !h.hooks), true);
    assert.equal(Array.isArray(agCfg['okf-enforcement'].Stop), true);
    assert.equal(agCfg['okf-enforcement'].Stop.every(h => typeof h.command === 'string' && !h.hooks), true);

    // 4. Idempotent re-run reports unchanged with no duplicates
    const rerunRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'all', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(rerunRes.results.every(r => r.status === 'unchanged'), true);
    const claudeAfter = JSON.parse(fs.readFileSync(path.join(tmp, '.claude', 'settings.json'), 'utf8'));
    assert.equal(claudeAfter.hooks.PreToolUse.length, 2);

    // 5. Custom pre-commit hook and custom core.hooksPath are guarded unless --force
    fs.writeFileSync(preCommitPath, '#!/usr/bin/env sh\necho custom-hook\n', 'utf8');
    const skipRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'git', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(skipRes.results[0].status, 'skipped_custom');
    assert.ok(fs.readFileSync(preCommitPath, 'utf8').includes('custom-hook'));

    execFileSync('git', ['config', 'core.hooksPath', '.custom-hooks'], { cwd: tmp, stdio: 'ignore' });
    const forceRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'git', '--force', '--json'], {
        cwd: tmp,
        encoding: 'utf8'
      })
    );
    assert.equal(forceRes.results[0].status, 'updated');
    assert.equal(
      execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: tmp, encoding: 'utf8' }).trim(),
      '.githooks'
    );

    // 6. User scope targets homeDir cleanly (and respects explicit claudeConfigDir / CLAUDE_CONFIG_DIR)
    const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
    const userRes = installHooks({
      workspaceRoot: tmp,
      targets: ['claude', 'antigravity'],
      scope: 'user',
      homeDir: tmpHome
    });
    assert.equal(userRes.success, true);
    assert.equal(fs.existsSync(path.join(tmpHome, '.claude', 'settings.json')), true);
    assert.equal(fs.existsSync(path.join(tmpHome, '.gemini', 'config', 'hooks.json')), true);

    const customProfileDir = path.join(tmpHome, '.claude-work');
    const profileRes = installHooks({
      workspaceRoot: tmp,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });
    assert.equal(profileRes.success, true);
    assert.equal(profileRes.results[0].path, path.join(customProfileDir, 'settings.json'));
    assert.equal(fs.existsSync(path.join(customProfileDir, 'settings.json')), true);

    const cliProfileDir = path.join(tmpHome, '.claude-enterprise');
    const cliProfileRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--install-hooks', 'claude', '--scope', 'user', '--json'], {
        cwd: tmp,
        encoding: 'utf8',
        env: { ...process.env, CLAUDE_CONFIG_DIR: cliProfileDir }
      })
    );
    assert.equal(cliProfileRes.success, true);
    assert.equal(cliProfileRes.results[0].path, path.join(cliProfileDir, 'settings.json'));
    assert.equal(fs.existsSync(path.join(cliProfileDir, 'settings.json')), true);

    // 7. Legacy inline [OKF Stop Gate] hook upgrades in place without duplicates
    const legacyClaudePath = path.join(tmp, '.claude', 'settings.json');
    fs.writeFileSync(
      legacyClaudePath,
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: "node -e \"console.error('[OKF Stop Gate] legacy');process.exit(2);\"" }
              ]
            }
          ]
        }
      }, null, 2),
      'utf8'
    );
    const upgradeRes = installHooks({ workspaceRoot: tmp, targets: ['claude'], scope: 'project' });
    assert.equal(upgradeRes.results[0].status, 'updated');
    const upgradedClaude = JSON.parse(fs.readFileSync(legacyClaudePath, 'utf8'));
    assert.equal(upgradedClaude.hooks.Stop.length, 1, 'Upgraded legacy Stop hook must not duplicate');
    assert.ok(upgradedClaude.hooks.Stop[0].hooks[0].command.includes('hook-stop-gate.js'));
  } finally {
    cleanupDir(tmp);
    cleanupDir(tmpHome);
  }
});

test('hook-stop-gate exempts steering notices, guards stop loops, resolves ancestor bundles, and nudges unmaintained ops turns', () => {
  const tmp = createTempDir('okf-stop-gate-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    const nestedDir = path.join(tmp, 'services', 'gateway');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway/index.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = {};\n', 'utf8');
    // Outdated steering file (must NOT block Stop gate!)
    fs.writeFileSync(
      path.join(tmp, 'CLAUDE.md'),
      '# Acme App\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    // 1. Ancestor bundle lookup from nested directory
    const found = stopGate.findClosestOkfBundle(nestedDir);
    assert.ok(found, 'Must resolve ancestor docs/okf bundle');
    assert.equal(path.resolve(found.bundleDir), path.resolve(bundleRoot));
    assert.equal(path.resolve(found.workspaceRoot), path.resolve(tmp));

    // 2. Outdated steering warning alone does NOT block Claude or Antigravity
    assert.equal(stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: nestedDir } }).block, false);
    assert.equal(stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: nestedDir } }).block, false);

    // 3. Transcript with remote ops command and no OKF update nudges
    const opsTranscript = path.join(tmp, 'ops-session.jsonl');
    fs.writeFileSync(
      opsTranscript,
      [
        JSON.stringify({ type: 'user', message: { content: 'Check the gateway daemon status' } }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }]
          }
        })
      ].join('\n') + '\n',
      'utf8'
    );
    const opsBlock = stopGate.evaluateStopGate({
      runtime: 'claude',
      payload: { cwd: tmp, transcript_path: opsTranscript }
    });
    assert.equal(opsBlock.block, true, 'Unmaintained remote/ops command must nudge Stop gate');

    // 4. Loop guards always allow exit
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: opsTranscript, stop_hook_active: true } }).block,
      false
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcript_path: opsTranscript, continuationActive: true } }).block,
      false
    );

    // 5. Updating okf/ or running maintain.js clears the ops nudge
    const maintainedTranscript = path.join(tmp, 'ops-maintained.jsonl');
    fs.writeFileSync(
      maintainedTranscript,
      [
        JSON.stringify({ type: 'user', message: { content: 'Check the gateway daemon status' } }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
              { type: 'tool_use', name: 'Edit', input: { file_path: path.join(bundleRoot, 'concepts', 'gateway.md') } }
            ]
          }
        })
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: maintainedTranscript } }).block,
      false
    );

    // 6. Simple 1-command Q&A turn does not nudge
    const qaTranscript = path.join(tmp, 'qa-session.jsonl');
    fs.writeFileSync(
      qaTranscript,
      [
        JSON.stringify({ type: 'user', message: { content: 'List JS files' } }),
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls services/gateway' } }] }
        })
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(
      stopGate.inspectCurrentTurnForUnmaintainedOps(qaTranscript).shouldNudge,
      false
    );

    // 7. Real code drift DOES block even when steering notice is also present
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = { changed: true };\n', 'utf8');
    const driftBlock = stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp } });
    assert.equal(driftBlock.block, true, 'Real drift warnings must block Stop gate');
    assert.ok(driftBlock.reason.includes('1 warning(s)'), `Unexpected drift reason: ${driftBlock.reason}`);

    // 8. Antigravity camelCase transcriptPath support with USER_INPUT + PLANNER_RESPONSE
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['checkout', '--', 'services/gateway/index.js'], { cwd: tmp, stdio: 'ignore' });
    const agOpsTranscript = path.join(tmp, 'ag-ops-session.jsonl');
    fs.writeFileSync(
      agOpsTranscript,
      [
        JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>Check gateway daemon status</USER_REQUEST>' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }]
        })
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agOpsTranscript } }).block,
      true,
      'Antigravity transcriptPath with unmaintained remote ops must nudge Stop gate'
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agOpsTranscript, continuationActive: true } }).block,
      false,
      'Antigravity continuationActive must bypass Stop gate'
    );
    const agMaintainedTranscript = path.join(tmp, 'ag-ops-maintained.jsonl');
    fs.writeFileSync(
      agMaintainedTranscript,
      [
        JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>Check gateway daemon status</USER_REQUEST>' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
            { name: 'edit_file', args: { Path: path.join(bundleRoot, 'concepts', 'gateway.md') } }
          ]
        })
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agMaintainedTranscript } }).block,
      false,
      'Antigravity edit_file targeting okf/ must clear unmaintained-ops nudge'
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate exempts pure VCS/heredoc commands, ignores Stop hook feedback turns, and forwards session_id telemetry', () => {
  const tmp = createTempDir('okf-stop-gate-vcs-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.mkdirSync(path.join(tmp, 'services'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    const writeTurn = (name, cmd, extraRecords = []) => {
      const p = path.join(tmp, name);
      const records = [
        { type: 'user', message: { content: 'Commit the documentation changes' } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] } },
        ...extraRecords
      ];
      fs.writeFileSync(p, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return p;
    };

    // 1. Pure git add + git commit heredoc mentioning RPort, ssh, docker, kubectl
    const commitHeredoc = [
      'cd /acme/webapp; git add docs/okf && git commit -q -F - <<\'E\'',
      'docs: update gateway notes',
      '',
      'Mentions RPort tunnel, ssh access, docker logs, and kubectl rollout.',
      'E'
    ].join('\n');
    const tCommit = writeTurn('commit-heredoc.jsonl', commitHeredoc);
    const resCommit = stopGate.inspectCurrentTurnForUnmaintainedOps(tCommit);
    assert.equal(resCommit.shouldNudge, false, 'Pure git commit heredoc mentioning ops keywords must not nudge');
    assert.equal(resCommit.hasRemoteOrOpsCommand, false);
    assert.equal(resCommit.nonOkfShellCalls, 0);
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: tCommit } }).block,
      false
    );

    // 2. Inline git commit -m and gh pr create mentioning ops keywords
    const tInlineGit = writeTurn('inline-git.jsonl', 'git commit -m "fix ssh and kubectl reconnect"');
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tInlineGit).shouldNudge, false);
    const tGh = writeTurn('gh-pr.jsonl', 'gh pr create --title "rport fix" --body "systemctl restart note"');
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tGh).shouldNudge, false);

    // 3. Mixed git commit -m "fix ssh" && echo done (and heredoc commit followed by && echo ok)
    const tMixedEcho = writeTurn('mixed-echo.jsonl', 'git commit -m "fix ssh" && echo done');
    const resMixedEcho = stopGate.inspectCurrentTurnForUnmaintainedOps(tMixedEcho);
    assert.equal(resMixedEcho.hasRemoteOrOpsCommand, false);
    assert.equal(resMixedEcho.shouldNudge, false);
    const tHeredocEcho = writeTurn(
      'heredoc-echo.jsonl',
      'git commit -F - <<\'E\'\nMentions rport and ssh\nE\necho ok'
    );
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tHeredocEcho).hasRemoteOrOpsCommand, false);
    const tHeredocChained = writeTurn(
      'heredoc-chained.jsonl',
      'git commit -F - <<\'E\' && echo ok\nMentions rport and ssh\nE'
    );
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tHeredocChained).hasRemoteOrOpsCommand, false);

    // 4. Real ops via python heredoc must still nudge
    const tPyHeredoc = writeTurn(
      'py-heredoc.jsonl',
      'cd /acme/ops; python - <<\'E\'\nsys.path.insert(0, "rport-server")\nprint("check")\nE'
    );
    const resPyHeredoc = stopGate.inspectCurrentTurnForUnmaintainedOps(tPyHeredoc);
    assert.equal(resPyHeredoc.hasRemoteOrOpsCommand, true, 'Python heredoc referencing rport-server must flag ops');
    assert.equal(resPyHeredoc.shouldNudge, true);

    // 5. Command substitution inside git and chained ops must still nudge
    const tCmdSub = writeTurn('git-cmdsub.jsonl', 'git commit -m "$(ssh ops@192.0.2.10 hostname)"');
    const resCmdSub = stopGate.inspectCurrentTurnForUnmaintainedOps(tCmdSub);
    assert.equal(resCmdSub.hasRemoteOrOpsCommand, true, 'Command substitution running ssh inside git must flag ops');
    assert.equal(resCmdSub.shouldNudge, true);
    const tChainedOps = writeTurn('git-chained-ops.jsonl', 'git commit -m "docs" && systemctl restart gateway');
    const resChainedOps = stopGate.inspectCurrentTurnForUnmaintainedOps(tChainedOps);
    assert.equal(resChainedOps.hasRemoteOrOpsCommand, true, 'Chained systemctl after git commit must flag ops');
    assert.equal(resChainedOps.shouldNudge, true);

    // 6. Stop hook feedback: user record without isMeta must be ignored as a real user turn
    const tStopFeedback = writeTurn(
      'stop-feedback.jsonl',
      'ssh ops@192.0.2.10 "systemctl status gateway"',
      [{ type: 'user', message: { content: 'Stop hook feedback:\n[OKF Stop Gate] This turn ran operational/troubleshooting shell commands.' } }]
    );
    const resStopFeedback = stopGate.inspectCurrentTurnForUnmaintainedOps(tStopFeedback);
    assert.equal(resStopFeedback.hasRemoteOrOpsCommand, true, 'Stop hook feedback without isMeta must not reset the real turn');
    assert.equal(resStopFeedback.shouldNudge, true);

    // 7. Telemetry propagation: session_id flows to okf-lint as OKF_CONVERSATION_ID
    const telFile = path.join(tmp, 'telemetry.jsonl');
    const cleanEnv = { ...process.env, OKF_TELEMETRY_PATH: telFile };
    delete cleanEnv.OKF_DISABLE_TELEMETRY;
    delete cleanEnv.OKF_INTERNAL_CALL;
    delete cleanEnv.OKF_CONVERSATION_ID;
    delete cleanEnv.ANTIGRAVITY_CONVERSATION_ID;
    delete cleanEnv.CLAUDE_SESSION_ID;
    const expectedSessionId = '00000000-0000-4000-8000-000000000099';
    const evalRes = stopGate.evaluateStopGate({
      runtime: 'claude',
      payload: { cwd: tmp, session_id: expectedSessionId },
      env: cleanEnv
    });
    assert.equal(evalRes.block, false);
    assert.ok(fs.existsSync(telFile), 'Expected okf-lint telemetry file to be written');
    const telEntries = fs.readFileSync(telFile, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
    const lintEntry = telEntries.find(e => e.skill === 'okf-lint');
    assert.ok(lintEntry, 'Expected an okf-lint telemetry entry');
    assert.equal(lintEntry.conversationId, expectedSessionId, 'Stop hook must forward session_id as OKF_CONVERSATION_ID');
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate returns Claude JSON block on exit 0, skips background commands, and thresholds read-only ops', () => {
  const tmp = createTempDir('okf-stop-gate-json-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'services'), { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGatePath = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js');
    const stopGate = require(stopGatePath);
    const { spawnSync } = require('child_process');

    // 1. Claude CLI protocol: clean workspace exits 0 with empty stdout/stderr
    const cleanRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(cleanRun.status, 0);
    assert.equal(cleanRun.stdout, '');
    assert.equal(cleanRun.stderr, '');

    // 2. Claude CLI protocol: drifted workspace exits 0 with JSON block on stdout and empty stderr
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = { changed: true };\n', 'utf8');
    const claudeDriftRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(claudeDriftRun.status, 0, 'Claude Stop hook must exit 0 when returning JSON block');
    assert.equal(claudeDriftRun.stderr, '', 'Claude Stop hook must not write block reason to stderr');
    const claudePayload = JSON.parse(claudeDriftRun.stdout);
    assert.equal(claudePayload.decision, 'block');
    assert.ok(claudePayload.reason.includes('[OKF Stop Gate]'));

    // 3. Antigravity CLI protocol: drifted workspace exits 0 with decision: 'continue'
    const agDriftRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'antigravity'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(agDriftRun.status, 0);
    const agPayload = JSON.parse(agDriftRun.stdout);
    assert.equal(agPayload.decision, 'continue');
    assert.ok(agPayload.reason.includes('[OKF Stop Gate]'));

    // Restore clean tree for transcript checks
    execFileSync('git', ['checkout', '--', 'services/gateway.js'], { cwd: tmp, stdio: 'ignore' });

    const writeRecords = (name, records) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return p;
    };

    // 4. Backgrounded Claude and Antigravity commands are skipped
    const bgClaude = writeRecords('bg-claude.jsonl', [
      { type: 'user', message: { content: 'Restart the gateway when quiet' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'systemctl restart gateway && journalctl -u gateway', run_in_background: true }
          }]
        }
      }
    ]);
    const bgClaudeRes = stopGate.inspectCurrentTurnForUnmaintainedOps(bgClaude);
    assert.equal(bgClaudeRes.shouldNudge, false);
    assert.equal(bgClaudeRes.hasRemoteOrOpsCommand, false);
    assert.equal(bgClaudeRes.readonlyOpsCalls, 0);
    assert.equal(bgClaudeRes.nonOkfShellCalls, 0);

    const bgAg = writeRecords('bg-ag.jsonl', [
      { type: 'USER_INPUT', content: '<USER_REQUEST>Restart gateway daemon</USER_REQUEST>' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'systemctl restart gateway', IsDaemon: true } }]
      }
    ]);
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(bgAg).shouldNudge, false);

    // 5. Single read-only inspection calls do not nudge
    const roJournal = writeRecords('ro-journal.jsonl', [
      { type: 'user', message: { content: 'Check recent logs' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'cat > check.sh <<\'E\'\njournalctl -u gateway --since "5 min ago"\nE\npython runner.py check.sh' }
          }]
        }
      }
    ]);
    const roJournalRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roJournal);
    assert.equal(roJournalRes.hasRemoteOrOpsCommand, false);
    assert.equal(roJournalRes.readonlyOpsCalls, 1);
    assert.equal(roJournalRes.shouldNudge, false);

    const roSystemctl = writeRecords('ro-systemctl.jsonl', [
      { type: 'user', message: { content: 'Check service status' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'systemctl --no-pager status gateway' } }] }
      }
    ]);
    const roSystemctlRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roSystemctl);
    assert.equal(roSystemctlRes.hasRemoteOrOpsCommand, false);
    assert.equal(roSystemctlRes.readonlyOpsCalls, 1);
    assert.equal(roSystemctlRes.shouldNudge, false);

    const roDocker = writeRecords('ro-docker.jsonl', [
      { type: 'user', message: { content: 'Tail container logs' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'docker logs gateway --tail 50' } }] }
      }
    ]);
    const roDockerRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roDocker);
    assert.equal(roDockerRes.hasRemoteOrOpsCommand, false);
    assert.equal(roDockerRes.readonlyOpsCalls, 1);
    assert.equal(roDockerRes.shouldNudge, false);

    // 6. Two read-only inspection calls in one turn DO nudge
    const roTwoCalls = writeRecords('ro-two.jsonl', [
      { type: 'user', message: { content: 'Investigate gateway logs and status' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'journalctl -u gateway --since "5 min ago"' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'systemctl status gateway' } }
          ]
        }
      }
    ]);
    const roTwoRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roTwoCalls);
    assert.equal(roTwoRes.hasRemoteOrOpsCommand, false);
    assert.equal(roTwoRes.readonlyOpsCalls, 2);
    assert.equal(roTwoRes.shouldNudge, true);

    // 7. Mixed read-only + mutating command in heredoc and docker exec DO nudge immediately
    const mixedHeredoc = writeRecords('mixed-heredoc.jsonl', [
      { type: 'user', message: { content: 'Restart gateway' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'cat > rs.sh <<\'E\'\nP=$(systemctl show -p MainPID --value gateway)\nsystemctl restart gateway\nE\npython runner.py rs.sh' }
          }]
        }
      }
    ]);
    const mixedHeredocRes = stopGate.inspectCurrentTurnForUnmaintainedOps(mixedHeredoc);
    assert.equal(mixedHeredocRes.hasRemoteOrOpsCommand, true);
    assert.equal(mixedHeredocRes.shouldNudge, true);

    const dockerExec = writeRecords('docker-exec.jsonl', [
      { type: 'user', message: { content: 'Shell into gateway container' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'docker exec gateway sh' } }] }
      }
    ]);
    const dockerExecRes = stopGate.inspectCurrentTurnForUnmaintainedOps(dockerExec);
    assert.equal(dockerExecRes.hasRemoteOrOpsCommand, true);
    assert.equal(dockerExecRes.shouldNudge, true);

    // 8. Chained lint + read-only ops command is not exempted as a simple OKF command
    const chainedOkfReadonly = writeRecords('chained-okf-ro.jsonl', [
      { type: 'user', message: { content: 'Lint and check logs' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node okf-lint/scripts/lint.js && journalctl -u gateway' } }] }
      }
    ]);
    const chainedRes = stopGate.inspectCurrentTurnForUnmaintainedOps(chainedOkfReadonly);
    assert.equal(chainedRes.hasRemoteOrOpsCommand, false);
    assert.equal(chainedRes.readonlyOpsCalls, 1);
    assert.equal(chainedRes.nonOkfShellCalls, 1);
    assert.equal(chainedRes.shouldNudge, false);
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate handles multiline VCS commits, PR payload heredocs, and pure local read-only shell turns', () => {
  const tmp = createTempDir('okf-stop-gate-fp-');
  try {
    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    const writeRecords = (name, records) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return p;
    };

    // 1. Multiline double-quoted git commit -m with variable assignment and line continuation mentioning ops keywords
    const multilineCommitCmd = [
      'cd /acme/webapp && T="Co-Authored-By: Acme Bot <bot@example.invalid>" && \\',
      'git add docs/okf && git commit -q -m "docs(okf): update gateway incident notes',
      '',
      'Summarizes the power-loss review over rport and ssh.',
      '',
      '$T" && git status --short'
    ].join('\n');
    const tMultiCommit = writeRecords('multiline-commit.jsonl', [
      { type: 'user', message: { content: 'Commit the documentation updates' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: multilineCommitCmd } }] } }
    ]);
    const multiRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tMultiCommit);
    assert.equal(multiRes.hasRemoteOrOpsCommand, false, 'Multiline git commit -m mentioning rport/ssh must not flag ops');
    assert.equal(multiRes.nonOkfShellCalls, 0, 'Pure VCS + var assignment + continuation must not increment nonOkfShellCalls');
    assert.equal(multiRes.shouldNudge, false);

    // 2. Azure DevOps PR submission with cat > pr.py payload heredoc mentioning rport health check
    const azPrCmd = [
      'cd /acme/scratchpad',
      "cat > pr.py <<'EOF'",
      'import json',
      "d = '''Documentation only.",
      'Mentions the 2-hourly rport health check and ssh diagnostics.',
      "'''",
      'json.dump({"title": "docs: update notes", "description": d}, open("pr.json", "w"))',
      'EOF',
      'python pr.py',
      'az rest --method post --url "https://example.invalid/_apis/git/repositories/webapp/pullrequests?api-version=7.0" --body @pr.json',
      'az repos pr show --id 42 --query "{status:status}" -o json'
    ].join('\n');
    const tAzPr = writeRecords('az-pr.jsonl', [
      { type: 'user', message: { content: 'Create a pull request' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: azPrCmd } }] } }
    ]);
    const azPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tAzPr);
    assert.equal(azPrRes.hasRemoteOrOpsCommand, false, 'PR payload heredoc mentioning rport/ssh must not flag ops');
    assert.equal(azPrRes.shouldNudge, false);

    // 3. Plain data heredoc (pr.md) + gh pr create --body-file
    const mdPrCmd = [
      "cat > pr.md <<'EOF'",
      'Notes on ssh connectivity and rport tunnel timeout handling.',
      'EOF',
      'gh pr create --title "docs: notes" --body-file pr.md'
    ].join('\n');
    const tMdPr = writeRecords('md-pr.jsonl', [
      { type: 'user', message: { content: 'Open PR' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: mdPrCmd } }] } }
    ]);
    const mdPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tMdPr);
    assert.equal(mdPrRes.hasRemoteOrOpsCommand, false, 'Plain .md heredoc mentioning ops words must not flag ops');
    assert.equal(mdPrRes.shouldNudge, false);

    // 4. 5+ pure local read-only shell commands in one turn must not nudge
    const tLocalRo = writeRecords('local-ro.jsonl', [
      { type: 'user', message: { content: 'Inspect unstaged docs folders' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ls -la docs/' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'grep -ni "gateway" docs/okf/index.md | head -20' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'cat docs/okf/log.md | wc -l' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'head -20 README.md' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'for d in api web; do git status --short "$d" | sed \'s/^?? //\' | awk \'{print}\'; done' } }
          ]
        }
      }
    ]);
    const localRoRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tLocalRo);
    assert.equal(localRoRes.hasRemoteOrOpsCommand, false);
    assert.equal(localRoRes.nonOkfShellCalls, 0, 'Pure local read-only commands must not count toward nonOkfShellCalls');
    assert.equal(localRoRes.shouldNudge, false);

    // 5. Negative guards: 4 non-readonly python calls still nudge
    const tFourPy = writeRecords('four-py.jsonl', [
      { type: 'user', message: { content: 'Run checks' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'python script1.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script2.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script3.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script4.py' } }
          ]
        }
      }
    ]);
    const fourPyRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tFourPy);
    assert.equal(fourPyRes.nonOkfShellCalls, 4);
    assert.equal(fourPyRes.shouldNudge, true);

    // 6. Negative guards: sed -i and > write redirect are NOT pure local read-only
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand("sed -i 's/foo/bar/' file.txt"), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('echo hi > out.txt'), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('find . -name "*.tmp" -delete'), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('echo $(python probe.py)'), false);

    // 7. Negative guard: PR heredoc that executes subprocess ssh or systemctl restart still flags ops
    const evilPrCmd = [
      "cat > pr.py <<'EOF'",
      'import subprocess',
      'subprocess.run(["ssh", "ops@192.0.2.10", "hostname"])',
      'EOF',
      'az repos pr show --id 12'
    ].join('\n');
    const tEvilPr = writeRecords('evil-pr.jsonl', [
      { type: 'user', message: { content: 'Run PR helper' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: evilPrCmd } }] } }
    ]);
    const evilPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tEvilPr);
    assert.equal(evilPrRes.hasRemoteOrOpsCommand, true, 'PR heredoc invoking subprocess ssh must still flag ops');
    assert.equal(evilPrRes.shouldNudge, true);

    // 8. Shell writes/edits targeting okf/*.md mark maintainedInTurn = true (parity with Edit/Write)
    const shellCatOkfCmd = [
      'cd /acme/webapp',
      "cat > docs/okf/concepts/incident.md <<'EOF'",
      '# Incident',
      'EOF',
      "python - <<'EOF'",
      'p = "docs/okf/log.md"',
      's = open(p, encoding="utf-8").read()',
      'open(p, "w", encoding="utf-8").write(s + "\\n- Fixed\\n")',
      'EOF'
    ].join('\n');
    const tShellCatOkf = writeRecords('shell-cat-okf.jsonl', [
      { type: 'user', message: { content: 'Check staging and document incident' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
            { type: 'tool_use', name: 'Bash', input: { command: shellCatOkfCmd } }
          ]
        }
      }
    ]);
    const shellCatOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tShellCatOkf);
    assert.equal(shellCatOkfRes.maintainedInTurn, true, 'Bash cat > docs/okf/*.md and python open(..., "w") must set maintainedInTurn');
    assert.equal(shellCatOkfRes.shouldNudge, false);

    const shellSedOkfCmd = "sed -i '10s/.*/Updated line 1\\n  line 2/' docs/okf/concepts/gateway.md";
    const tShellSedOkf = writeRecords('shell-sed-okf.jsonl', [
      { type: 'user', message: { content: 'Verify ssh and update notes' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "id"' } },
            { type: 'tool_use', name: 'Bash', input: { command: shellSedOkfCmd } }
          ]
        }
      }
    ]);
    const shellSedOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tShellSedOkf);
    assert.equal(shellSedOkfRes.maintainedInTurn, true, 'Multiline sed -i targeting okf/*.md must set maintainedInTurn');
    assert.equal(shellSedOkfRes.shouldNudge, false);

    // 9. Negative guard: read-only cat okf/index.md + ops must NOT set maintainedInTurn
    const tReadOnlyOkf = writeRecords('shell-read-okf.jsonl', [
      { type: 'user', message: { content: 'Check docs and server' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'cat docs/okf/index.md > /tmp/idx.txt' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }
          ]
        }
      }
    ]);
    const readOnlyOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tReadOnlyOkf);
    assert.equal(readOnlyOkfRes.maintainedInTurn, false, 'Reading docs/okf/index.md must not set maintainedInTurn');
    assert.equal(readOnlyOkfRes.shouldNudge, true);

    // 10. Ops keywords in directory paths, filenames, grep patterns, or ssh-keygen must NOT trigger false positives
    const envCommitCmd = [
      'PW=$(sed -nE "s/^TOKEN=//p" /acme/rport-server/.env.local | tr -d "\\r")',
      'git commit -q -F - -- docs/okf <<"E"',
      'docs: update gateway notes',
      'E'
    ].join('\n');
    const tEnvCommit = writeRecords('env-commit.jsonl', [
      { type: 'user', message: { content: 'Check for secrets and commit docs' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: envCommitCmd } }] } }
    ]);
    const envCommitRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tEnvCommit);
    assert.equal(envCommitRes.hasRemoteOrOpsCommand, false, 'Reading /acme/rport-server/.env.local via sed must not flag ops');
    assert.equal(envCommitRes.shouldNudge, false);

    const inspectOpsNamedFilesCmd = [
      'cd /acme/tools; git status -sb | head; ls -la rport-server rport-server/okf;',
      'cat rport-joining/rport.sh | head -50;',
      'grep -rliE "pairing|rport-installer|rport\\.exe" .'
    ].join(' ');
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand(inspectOpsNamedFilesCmd), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation(inspectOpsNamedFilesCmd), false);
    const tInspectOpsNamedFiles = writeRecords('inspect-ops-named-files.jsonl', [
      { type: 'user', message: { content: 'Inspect local repo scripts' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: inspectOpsNamedFilesCmd } }] } }
    ]);
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tInspectOpsNamedFiles).shouldNudge, false);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('ssh-keygen -lf /acme/.ssh/id_ed25519.pub'), false);
    assert.equal(stopGate.isPureVcsOrOkfShellCommand('node okf-query/scripts/query.js --file docs/rport-server.md'), true);

    // 11. Negative guards: wrapped/subshell/backtick ops invocations and mutating docker still flag ops
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('sudo /usr/bin/ssh ops@192.0.2.10 "systemctl status gateway"'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('bash -c "kubectl rollout restart deploy/web"'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('echo `ssh ops@192.0.2.10 id`'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('docker logs api'), false);
    assert.equal(stopGate.commandHasReadonlyOpsInvocation('docker logs api'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('docker exec -it api sh'), true);
  } finally {
    cleanupDir(tmp);
  }
});

test('okf-maintain --bootstrap scaffolds bundle, syncs steering, auto-detects hooks, and skips user-global hooks', () => {
  const tmp1 = createTempDir('okf-bootstrap-1-');
  const tmp2 = createTempDir('okf-bootstrap-2-');
  const tmpHome = createTempDir('okf-bootstrap-home-');
  try {
    initGitRepo(tmp1, 'main');
    fs.mkdirSync(path.join(tmpHome, '.agents', 'skills', 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, '.agents', 'skills', 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, '.agents', 'skills', 'okf-query', 'scripts', 'query.js'), '', 'utf8');
    fs.writeFileSync(path.join(tmpHome, '.agents', 'skills', 'okf-maintain', 'scripts', 'maintain.js'), '', 'utf8');
    const claudeEnv = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      CLAUDECODE: '1'
    };
    delete claudeEnv.CLAUDE_CONFIG_DIR;
    delete claudeEnv.ANTIGRAVITY_CONVERSATION_ID;
    delete claudeEnv.ANTIGRAVITY_LS_ADDRESS;
    delete claudeEnv.CLAUDE_SESSION_ID;

    // 1. Dry-run --check mutates nothing
    const checkRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--bootstrap', '--check', '--json'], {
        cwd: tmp1,
        encoding: 'utf8',
        env: claudeEnv
      })
    );
    assert.equal(checkRes.success, true);
    assert.equal(checkRes.checkOnly, true);
    assert.equal(checkRes.runtime, 'claude');
    assert.equal(checkRes.bundle.index.status, 'would_create');
    assert.equal(checkRes.bundle.log.status, 'would_create');
    assert.equal(checkRes.steering[0].file, 'CLAUDE.md');
    assert.equal(checkRes.steering[0].status, 'would_create');
    assert.equal(checkRes.hooks.every(h => h.status === 'would_install'), true);
    assert.equal(fs.existsSync(path.join(tmp1, 'okf', 'index.md')), false);
    assert.equal(fs.existsSync(path.join(tmp1, 'CLAUDE.md')), false);
    assert.equal(fs.existsSync(path.join(tmp1, '.githooks', 'pre-commit')), false);
    assert.equal(fs.existsSync(path.join(tmp1, '.claude', 'settings.json')), false);

    // 2. Real bootstrap with simulated Claude runtime creates bundle, CLAUDE.md, git + claude hooks, and passes lint
    const bootRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--bootstrap', '--json'], {
        cwd: tmp1,
        encoding: 'utf8',
        env: claudeEnv
      })
    );
    assert.equal(bootRes.success, true);
    assert.equal(bootRes.bundle.index.status, 'created');
    assert.equal(bootRes.bundle.log.status, 'created');
    assert.equal(bootRes.steering[0].file, 'CLAUDE.md');
    assert.equal(bootRes.steering[0].status, 'created');
    assert.ok(bootRes.hooks.some(h => h.target === 'git' && h.status === 'installed'));
    assert.ok(bootRes.hooks.some(h => h.target === 'claude' && h.status === 'installed'));
    assert.equal(bootRes.lint.passed, true);
    assert.equal(bootRes.lint.errors.length, 0);
    assert.equal(bootRes.lint.warnings.length, 0);
    assert.ok(fs.readFileSync(path.join(tmp1, 'okf', 'index.md'), 'utf8').includes('okf_version: 0.2'));
    const bootstrappedClaude = fs.readFileSync(path.join(tmp1, 'CLAUDE.md'), 'utf8');
    assert.ok(bootstrappedClaude.includes('<!-- okf-steering-version: 1.10.0 -->'));
    assert.ok(bootstrappedClaude.includes('$HOME/.agents/skills/'), 'Bootstrap must emit portable $HOME/.agents/skills/ path');

    // 3. Idempotent re-run reports unchanged across bundle, steering, and hooks
    const rerunRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--bootstrap', '--json'], {
        cwd: tmp1,
        encoding: 'utf8',
        env: claudeEnv
      })
    );
    assert.equal(rerunRes.bundle.index.status, 'unchanged');
    assert.equal(rerunRes.bundle.log.status, 'unchanged');
    assert.equal(rerunRes.steering[0].status, 'unchanged');
    assert.equal(rerunRes.hooks.every(h => h.status === 'unchanged'), true);

    // 4. User-global skip: install user-scoped Claude hook into custom profile and verify repo 2 skips project Claude hook
    initGitRepo(tmp2, 'main');
    const customProfileDir = path.join(tmpHome, '.claude-work');
    const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
    const { bootstrapWorkspace } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'bootstrap.js'));
    installHooks({
      workspaceRoot: tmp2,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });

    const libSkipRes = bootstrapWorkspace({
      workspaceRoot: tmp2,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      checkOnly: true
    });
    assert.ok(libSkipRes.hooks.some(h => h.target === 'claude' && h.status === 'skipped_user_global'));

    const cliSkipEnv = { ...claudeEnv, CLAUDE_CONFIG_DIR: customProfileDir };
    const cliSkipRes = JSON.parse(
      execFileSync(process.execPath, [SCRIPTS.maintain, '--bootstrap', '--json'], {
        cwd: tmp2,
        encoding: 'utf8',
        env: cliSkipEnv
      })
    );
    assert.ok(cliSkipRes.hooks.some(h => h.target === 'git' && h.status === 'installed'));
    assert.ok(cliSkipRes.hooks.some(h => h.target === 'claude' && h.status === 'skipped_user_global'));
    assert.equal(fs.existsSync(path.join(tmp2, '.claude', 'settings.json')), false);

    // 5. Existing non-OKF CLAUDE.md preserves prose and appends OKF steering block
    const tmpAppend = path.join(tmpHome, 'acme-append');
    fs.mkdirSync(tmpAppend, { recursive: true });
    initGitRepo(tmpAppend, 'main');
    fs.writeFileSync(path.join(tmpAppend, 'CLAUDE.md'), '# Acme Service\n\nAlways run unit tests.\n', 'utf8');
    const appendRes = bootstrapWorkspace({
      workspaceRoot: tmpAppend,
      runtime: 'claude',
      homeDir: tmpHome,
      hooksArg: 'none'
    });
    assert.equal(appendRes.steering[0].status, 'appended');
    const appendedText = fs.readFileSync(path.join(tmpAppend, 'CLAUDE.md'), 'utf8');
    assert.ok(appendedText.includes('Always run unit tests.'));
    assert.ok(appendedText.includes('Pre-Completion Verification Gate'));
    assert.deepEqual(appendRes.hooks, []);

    // 6. Existing outdated AGENTS.md updates in place
    const tmpUpdate = path.join(tmpHome, 'acme-update');
    fs.mkdirSync(tmpUpdate, { recursive: true });
    initGitRepo(tmpUpdate, 'main');
    fs.writeFileSync(
      path.join(tmpUpdate, 'AGENTS.md'),
      '# Acme Worker\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const updateRes = bootstrapWorkspace({
      workspaceRoot: tmpUpdate,
      runtime: 'antigravity',
      homeDir: tmpHome,
      hooksArg: 'none'
    });
    assert.equal(updateRes.steering[0].file, 'AGENTS.md');
    assert.equal(updateRes.steering[0].status, 'updated');
    assert.ok(fs.readFileSync(path.join(tmpUpdate, 'AGENTS.md'), 'utf8').includes('<!-- okf-steering-version: 1.10.0 -->'));
  } finally {
    cleanupDir(tmp1);
    cleanupDir(tmp2);
    cleanupDir(tmpHome);
  }
});

test('hook-session-start detects steering/hook/v0.1 drift silently on clean/non-OKF repos for Claude and Antigravity', () => {
  const tmpNonOkf = createTempDir('okf-ss-none-');
  const tmpClean = createTempDir('okf-ss-clean-');
  const tmpClaude = createTempDir('okf-ss-claude-');
  const tmpAg = createTempDir('okf-ss-ag-');
  const tmpHome = createTempDir('okf-ss-home-');
  const sessionStartScript = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-session-start.js');
  const { evaluateSessionStart } = require(sessionStartScript);
  const { bootstrapWorkspace } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'bootstrap.js'));
  const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const skillsStubRoot = path.join(tmpHome, '.agents', 'skills');

  try {
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-query', 'scripts', 'query.js'), '', 'utf8');
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts', 'maintain.js'), '', 'utf8');

    const isolatedEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };
    delete isolatedEnv.CLAUDE_CONFIG_DIR;

    // 1. Non-OKF repo is completely silent on both runtimes
    const noneRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpNonOkf },
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    assert.equal(noneRes.hasDrift, false);
    assert.equal(noneRes.message, null);
    const agNoneStdout = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'antigravity'], {
      input: JSON.stringify({ cwd: tmpNonOkf }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    assert.equal(agNoneStdout, '{}');
    const claudeNoneStdout = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonOkf }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    assert.equal(claudeNoneStdout, '');

    // 2. Clean bootstrapped OKF repo reports no drift
    initGitRepo(tmpClean, 'main');
    bootstrapWorkspace({
      workspaceRoot: tmpClean,
      runtime: 'claude',
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    const cleanRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpClean },
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    assert.equal(cleanRes.hasDrift, false);

    // 3. Outdated CLAUDE.md + missing git hook reports drift while skipping user-global Claude hook
    initGitRepo(tmpClaude, 'main');
    fs.mkdirSync(path.join(tmpClaude, 'okf'), { recursive: true });
    fs.writeFileSync(path.join(tmpClaude, 'okf', 'index.md'), '---\nokf_version: 0.2\n---\n\n# Acme\n', 'utf8');
    fs.writeFileSync(path.join(tmpClaude, 'okf', 'log.md'), '# Log\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpClaude, 'CLAUDE.md'),
      '# Acme\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const customProfileDir = path.join(tmpHome, '.claude-work');
    installHooks({
      workspaceRoot: tmpClaude,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });
    const claudeDrift = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpClaude },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(claudeDrift.hasDrift, true);
    assert.ok(claudeDrift.message.includes('CLAUDE.md outdated'));
    assert.ok(claudeDrift.message.includes('git hook not installed'));
    assert.ok(claudeDrift.message.includes('okf-maintain --bootstrap'));
    assert.ok(!claudeDrift.message.includes('claude hook not installed'), 'User-global Claude hook must not be reported as drift');

    // 4. Antigravity multi-root workspacePaths with legacy v0.1 bundle + outdated AGENTS.md
    initGitRepo(tmpAg, 'main');
    fs.mkdirSync(path.join(tmpAg, 'docs', 'okf'), { recursive: true });
    fs.writeFileSync(path.join(tmpAg, 'docs', 'okf', 'index.md'), '# Legacy v0.1 Index\n', 'utf8');
    fs.writeFileSync(path.join(tmpAg, 'docs', 'okf', 'log.md'), '# Log\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpAg, 'AGENTS.md'),
      '# Acme Worker\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const agOutRaw = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'antigravity'], {
      input: JSON.stringify({ workspacePaths: [tmpNonOkf, tmpAg] }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    const agOut = JSON.parse(agOutRaw);
    assert.ok(Array.isArray(agOut.injectSteps) && agOut.injectSteps.length === 1);
    const agMsg = agOut.injectSteps[0].systemMessage && agOut.injectSteps[0].systemMessage.systemMessage;
    assert.ok(typeof agMsg === 'string' && agMsg.includes('legacy v0.1 bundle'));
    assert.ok(agMsg.includes('AGENTS.md outdated'));
  } finally {
    cleanupDir(tmpNonOkf);
    cleanupDir(tmpClean);
    cleanupDir(tmpClaude);
    cleanupDir(tmpAg);
    cleanupDir(tmpHome);
  }
});

test('hook-session-start resolves custom Claude profiles and handles nested Git bundles cleanly', () => {
  const tmpHome = createTempDir('okf-ss-prof-home-');
  const tmpNonGit = createTempDir('okf-ss-prof-nongit-');
  const tmpParent = createTempDir('okf-ss-parent-repo-');
  const sessionStartScript = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-session-start.js');
  const { evaluateSessionStart } = require(sessionStartScript);
  const { bootstrapWorkspace, resolveClaudeProfileDir } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'bootstrap.js'));
  const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const skillsStubRoot = path.join(tmpHome, '.agents', 'skills');
  const customProfileDir = path.join(tmpHome, '.claude-work');

  try {
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-query', 'scripts', 'query.js'), '', 'utf8');
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts', 'maintain.js'), '', 'utf8');

    installHooks({
      workspaceRoot: tmpNonGit,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });

    // 1. Custom profile via env.CLAUDE_CONFIG_DIR (CLI subprocess, no homeDir override)
    bootstrapWorkspace({
      workspaceRoot: tmpNonGit,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    const profEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, CLAUDE_CONFIG_DIR: customProfileDir };
    const cliEnvOut = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonGit }),
      encoding: 'utf8',
      env: profEnv
    });
    assert.equal(cliEnvOut, '', 'CLAUDE_CONFIG_DIR user-global hook must suppress false "claude hook not installed" warning');

    // 2. Custom profile inferred from payload.transcript_path even when CLAUDE_CONFIG_DIR is unset
    const unsetEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };
    delete unsetEnv.CLAUDE_CONFIG_DIR;
    const transcriptInProfile = path.join(
      customProfileDir,
      'projects',
      'acme',
      '00000000-0000-4000-8000-000000000001.jsonl'
    );
    const cliTranscriptOut = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonGit, transcript_path: transcriptInProfile }),
      encoding: 'utf8',
      env: unsetEnv
    });
    assert.equal(cliTranscriptOut, '', 'transcript_path inside custom profile must resolve user-global Claude hook');

    // 3. Custom profile inferred from scriptDir when env and explicit homeDir are unset
    const inferredFromScript = resolveClaudeProfileDir({
      hasExplicitHome: false,
      env: {},
      transcriptPath: null,
      scriptDir: path.join(customProfileDir, 'skills', 'okf-maintain', 'scripts', 'lib')
    });
    assert.equal(path.resolve(inferredFromScript), path.resolve(customProfileDir));

    // 4. Nested OKF bundle inside a clean parent Git repo is completely silent
    initGitRepo(tmpParent, 'main');
    bootstrapWorkspace({
      workspaceRoot: tmpParent,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    const nestedCaseDir = path.join(tmpParent, 'cases', 'nested-case');
    fs.mkdirSync(path.join(nestedCaseDir, 'okf'), { recursive: true });
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'index.md'), '---\nokf_version: 0.2\n---\n\n# Nested Case\n', 'utf8');
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'log.md'), '# Log\n', 'utf8');

    const nestedCleanRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedCleanRes.hasDrift, false, 'Clean nested bundle inside bootstrapped parent Git repo must stay silent');
    assert.equal(nestedCleanRes.message, null);

    // 5. Nested bundle when parent CLAUDE.md is outdated reports parent repo drift (not nested CLAUDE.md/git hook)
    fs.writeFileSync(
      path.join(tmpParent, 'CLAUDE.md'),
      '# Acme Repo\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const nestedParentDrift = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedParentDrift.hasDrift, true);
    assert.ok(nestedParentDrift.message.includes('CLAUDE.md outdated'));
    assert.ok(nestedParentDrift.message.includes(path.basename(tmpParent)));
    assert.ok(!nestedParentDrift.message.includes('CLAUDE.md missing'));
    assert.ok(!nestedParentDrift.message.includes('git hook not installed'));

    // 6. Nested legacy v0.1 bundle inside clean parent Git repo flags only legacy v0.1
    bootstrapWorkspace({
      workspaceRoot: tmpParent,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'index.md'), '# Legacy Nested Index\n', 'utf8');
    const nestedLegacyRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedLegacyRes.hasDrift, true);
    assert.ok(nestedLegacyRes.message.includes('legacy v0.1 bundle'));
    assert.ok(!nestedLegacyRes.message.includes('CLAUDE.md missing'));
    assert.ok(!nestedLegacyRes.message.includes('git hook not installed'));
  } finally {
    cleanupDir(tmpHome);
    cleanupDir(tmpNonGit);
    cleanupDir(tmpParent);
  }
});

test('hooks templates match hooks-installer exports and skip out-of-workspace PreToolUse paths', () => {
  const {
    CLAUDE_HOOKS_TEMPLATE,
    ANTIGRAVITY_HOOKS_TEMPLATE
  } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const claudeTplFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'templates', 'hooks', 'claude-settings.hooks.json'), 'utf8')
  );
  const agTplFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'templates', 'hooks', 'antigravity-hooks.json'), 'utf8')
  );

  assert.deepEqual(claudeTplFile, CLAUDE_HOOKS_TEMPLATE, 'templates/hooks/claude-settings.hooks.json must match CLAUDE_HOOKS_TEMPLATE');
  assert.deepEqual(agTplFile, ANTIGRAVITY_HOOKS_TEMPLATE, 'templates/hooks/antigravity-hooks.json must match ANTIGRAVITY_HOOKS_TEMPLATE');

  const claudePreToolCmd = CLAUDE_HOOKS_TEMPLATE.hooks.PreToolUse[0].hooks[0].command;
  const agPreToolCmd = ANTIGRAVITY_HOOKS_TEMPLATE['okf-enforcement'].PreToolUse[0].hooks[0].command;
  assert.ok(claudePreToolCmd.includes('path.relative(cwd,path.resolve(cwd,p))'), 'Claude PreToolUse hook must guard out-of-workspace paths');
  assert.ok(agPreToolCmd.includes('path.relative(cwd,path.resolve(cwd,p))'), 'Antigravity PreToolUse hook must guard out-of-workspace paths');
});

test('okf-visualize escapes inline script payloads and embeds sanitization guards', () => {
  const tmpDir = createTempDir('okf-viz-hardening-');
  try {
    const bundleDir = path.join(tmpDir, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleDir, 'concepts'), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'index.md'), '---\nokf_version: 0.2\n---\n\n# Test Bundle\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleDir, 'concepts', 'xss-probe.md'),
      [
        '---',
        'type: Concept',
        'title: "Probe </script><script>alert(1)</script>"',
        'description: "Checks <!-- comment --> & payload"',
        'resource: "javascript:alert(1)"',
        'status: stable',
        '---',
        '',
        '# Overview',
        'Body payload: </script><img src=x onerror=alert(1)> [click](javascript:alert(2))'
      ].join('\n'),
      'utf8'
    );

    const outHtml = path.join(bundleDir, 'viz.html');
    execFileSync(process.execPath, [SCRIPTS.visualize, '--bundle', bundleDir, '--out', outHtml, '--no-open'], {
      cwd: tmpDir,
      encoding: 'utf8'
    });

    const html = fs.readFileSync(outHtml, 'utf8');
    const marker = '<script id="okf-bundle-payload" type="application/json">';
    const idx = html.indexOf(marker);
    assert.ok(idx !== -1, 'viz.html must embed non-executable okf-bundle-payload JSON script');
    const jsonStart = idx + marker.length;
    const jsonEnd = html.indexOf('</script>', jsonStart);
    const payloadText = html.slice(jsonStart, jsonEnd);
    assert.ok(!payloadText.includes('alert(1)</script>'), 'raw </script> must not appear inside okf-bundle-payload');
    assert.ok(payloadText.includes('\\u003c/script\\u003e'), 'embedded JSON must escape </script>');
    const parsedPayload = JSON.parse(payloadText);
    assert.ok(parsedPayload.bundle && Array.isArray(parsedPayload.bundle.nodes), 'okf-bundle-payload must parse cleanly as JSON');

    const cspMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    assert.ok(cspMatch, 'viz.html must include a Content-Security-Policy meta tag');
    assert.ok(!cspMatch[1].includes("script-src 'unsafe-inline'") && !cspMatch[1].includes("'unsafe-inline' https"), 'CSP script-src must not allow unsafe-inline');
    const vizJsText = fs.readFileSync(path.join(REPO_ROOT, 'okf-visualize', 'static', 'viz.js'), 'utf8');
    const expectedSha256 = crypto.createHash('sha256').update(vizJsText, 'utf8').digest('base64');
    assert.ok(cspMatch[1].includes(`'sha256-${expectedSha256}'`), 'CSP script-src must include exact SHA-256 hash of viz.js');
    assert.ok(html.includes('function sanitizeRenderedHtml('), 'viz.html must embed sanitizeRenderedHtml');
    assert.ok(html.includes('function isSafeHref('), 'viz.html must embed isSafeHref');
  } finally {
    cleanupDir(tmpDir);
  }
});
