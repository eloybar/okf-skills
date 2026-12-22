'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { SCRIPTS, SUITE_VERSION, STEERING_VERSION, createTempDir, initGitRepo, cleanupDir } = require('./helpers.js');

test('OKF lifecycle packages & skills (Steps 17-20): monorepo sub-packages, URIs, upgrade --skills, eval improvements', () => {
  const tempDir = createTempDir('okf-lifecycle-packages-');
  const scripts = SCRIPTS;
  initGitRepo(tempDir);
  fs.writeFileSync(path.join(tempDir, 'README.md'), '# Sandbox\n', 'utf8');
  execSync('git add . && git commit -m "chore: init"', { cwd: tempDir, stdio: 'ignore' });

  try {
  // === STEP 17: MONOREPO SUB-PACKAGE BUNDLES, UPGRADE §12/BULLET-LOG/COMMA-RESOURCE, AND FRONTIER CLEANUP ===
  console.log('Step 17: Testing monorepo sub-package bundles, okf-upgrade §12/bullet-log/comma-resource, and frontier cleanup...');

  const subPkgDir = path.join(tempDir, 'packages', 'keepalive-helper');
  const subBundleDir = path.join(subPkgDir, 'okf');
  fs.mkdirSync(path.join(subPkgDir, 'nodeA'), { recursive: true });
  fs.mkdirSync(path.join(subPkgDir, 'nodeB'), { recursive: true });
  fs.mkdirSync(path.join(subPkgDir, '__pycache__'), { recursive: true });
  fs.mkdirSync(subBundleDir, { recursive: true });

  fs.writeFileSync(path.join(subPkgDir, 'deploy.py'), 'print("deploy")\n');
  fs.writeFileSync(path.join(subPkgDir, 'nodeA', 'cfg.conf'), 'state MASTER\n');
  fs.writeFileSync(path.join(subPkgDir, 'nodeB', 'cfg.conf'), 'state BACKUP\n');
  fs.writeFileSync(path.join(subPkgDir, '__pycache__', 'deploy.cpython-311.pyc'), 'bytecode');
  fs.writeFileSync(path.join(tempDir, '.gitignore'), 'ignored_by_root.txt\n');
  fs.writeFileSync(path.join(subPkgDir, 'ignored_by_root.txt'), 'should be ignored via parent gitignore\n');

  // Sub-package index.md with extra legacy frontmatter keys and CRLF
  fs.writeFileSync(
    path.join(subBundleDir, 'index.md'),
    [
      '---',
      'okf_version: 0.2',
      'type: Index',
      'title: KeepAlive Index',
      'generated:',
      '  by: agent:claude-code/okf-bootstrap',
      '  at: 2026-03-08T00:00:00Z',
      '---',
      '',
      '# KeepAlive Bundle',
      '',
      '- [Live Configs](live-configs.md)'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  // Sub-package concept with comma-separated resource: and agent: prefix and CRLF
  fs.writeFileSync(
    path.join(subBundleDir, 'live-configs.md'),
    [
      '---',
      'type: Configuration',
      'title: Live Configs',
      'description: Node A and Node B live configs.',
      'resource: nodeA/, nodeB/',
      'generated:',
      '  by: agent:claude-code/okf-bootstrap',
      '  at: 2026-03-08T00:00:00Z',
      'sources:',
      '  - deploy.py',
      '---',
      '',
      '# Live Configs',
      'Covers [Live Configs](live-configs.md).'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  // Sub-package log.md with bullet-style dates and CRLF
  fs.writeFileSync(
    path.join(subBundleDir, 'log.md'),
    [
      '# Log',
      '',
      'Chronological record.',
      '',
      '- **2026-03-08** — Bundle bootstrapped by `agent:claude-code/okf-bootstrap`.',
      '- **2026-03-08** — Visualization generated (`viz.html`).'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  // 17a. Run okf-upgrade with --bundle okf from inside sub-package
  execSync(`node "${scripts.upgrade}" --bundle okf --user jdoe`, { cwd: subPkgDir, stdio: 'ignore' });

  const upgradedSubIndex = fs.readFileSync(path.join(subBundleDir, 'index.md'), 'utf8');
  assert.ok(upgradedSubIndex.includes('\r\n'), 'okf-upgrade must preserve CRLF in root index.md');
  assert.ok(!upgradedSubIndex.includes('type: Index'), 'okf-upgrade must strip non-okf_version keys from root index.md (§12)');

  const upgradedSubConcept = fs.readFileSync(path.join(subBundleDir, 'live-configs.md'), 'utf8');
  assert.ok(upgradedSubConcept.includes('\r\n'), 'okf-upgrade must preserve CRLF in concept files');
  assert.ok(upgradedSubConcept.includes('resource: nodeA/'), 'okf-upgrade must split comma-separated resource into primary resource');
  assert.ok(upgradedSubConcept.includes('- nodeB/'), 'okf-upgrade must add split comma-separated paths to sources');
  assert.ok(upgradedSubConcept.includes('by: claude-code/okf-bootstrap'), 'okf-upgrade must strip agent: prefix');

  const upgradedSubLog = fs.readFileSync(path.join(subBundleDir, 'log.md'), 'utf8');
  assert.ok(upgradedSubLog.includes('\r\n'), 'okf-upgrade must preserve CRLF in log.md');
  assert.ok(upgradedSubLog.includes('## 2026-03-08\r\n- Bundle bootstrapped by `claude-code/okf-bootstrap`.\r\n- Visualization generated (`viz.html`).'), 'okf-upgrade must normalize bullet-dated log entries into ## YYYY-MM-DD sections');

  // 17b. Verify lint --bundle okf inside sub-package resolves workspaceRoot to subPkgDir (0 warnings!)
  const subLintJson = JSON.parse(execSync(`node "${scripts.lint}" --bundle okf --json`, { cwd: subPkgDir }).toString());
  assert.equal(subLintJson.errors.length, 0, 'Sub-package lint with --bundle okf should have 0 errors');
  assert.equal(subLintJson.warnings.length, 0, 'Sub-package lint with --bundle okf should have 0 warnings (no false missing-resource warnings)');

  // 17c. Inject a stale __pycache__ bullet into index.md and run maintain inside sub-package
  fs.writeFileSync(
    path.join(subBundleDir, 'index.md'),
    upgradedSubIndex.trimEnd() + '\r\n\r\n## Not yet specified\r\n- `__pycache__/deploy.cpython-311.pyc` — Undocumented codebase file.\r\n- `deleted_ghost.py` — Undocumented codebase file.\r\n',
    'utf8'
  );
  execSync(`node "${scripts.maintain}"`, { cwd: subPkgDir, stdio: 'ignore' });
  const maintainedSubIndex = fs.readFileSync(path.join(subBundleDir, 'index.md'), 'utf8');
  assert.ok(!maintainedSubIndex.includes('__pycache__'), 'okf-maintain must remove excluded __pycache__/*.pyc bullets from ## Not yet specified');
  assert.ok(!maintainedSubIndex.includes('deleted_ghost.py'), 'okf-maintain must remove deleted file bullets from ## Not yet specified');
  assert.ok(!maintainedSubIndex.includes('ignored_by_root.txt'), 'okf-maintain must inherit ancestor .gitignore rules from monorepo root');
  const subDriftLintJson = JSON.parse(execSync(`node "${scripts.lint}" --bundle okf --drift --json`, { cwd: subPkgDir }).toString());
  assert.equal(subDriftLintJson.warnings.length, 0, 'Sub-package lint --drift after maintain should have 0 warnings');
  console.log('✓ Monorepo sub-package --bundle resolution, upgrade §12/bullet-log/comma-resource, and frontier cleanup verified.');

  // === STEP 18: PERCENT-ENCODED (%20) & FRAGMENT (#) FILE URIS, GIT: URIS, BACKTICK LINK LABELS, AND HAND-WRITTEN FRONTIER NOTES ===
  console.log('Step 18: Testing %20/fragment/git: URIs, backtick link labels, and multi-line hand-written frontier notes...');

  const spaceWorkspaceDir = path.join(tempDir, 'Acme Cloud Integrations', 'GatewayAuditor');
  const spaceBundleDir = path.join(spaceWorkspaceDir, 'okf');
  fs.mkdirSync(spaceBundleDir, { recursive: true });

  const spaceCodeFile = path.join(spaceWorkspaceDir, 'GatewayComms.cs');
  const spaceCompanionFile = path.join(spaceWorkspaceDir, 'gateway_journal_parse.py');
  const spaceEllipsisSqlFile = path.join(spaceWorkspaceDir, 'GetAuthorizedEndpointsWithRouting_2026_09_28_patch.sql');
  const childSubPkgOkfDir = path.join(spaceWorkspaceDir, 'troubleshoot_gateway_access', 'okf');
  fs.mkdirSync(childSubPkgOkfDir, { recursive: true });
  fs.writeFileSync(path.join(childSubPkgOkfDir, 'index.md'), '---\r\nokf_version: 0.2\r\n---\r\n# Nested Bundle\r\n');
  fs.writeFileSync(path.join(spaceWorkspaceDir, 'troubleshoot_gateway_access', 'gateway_access_check.py'), 'def check(): pass\r\n');
  fs.writeFileSync(spaceCodeFile, 'class GatewayComms {}\r\n');
  fs.writeFileSync(spaceCompanionFile, 'def parse(): pass\r\n');
  fs.writeFileSync(spaceEllipsisSqlFile, 'ALTER PROCEDURE Core.GetAuthorizedEndpointsWithRouting AS RETURN;\r\n');
  fs.writeFileSync(path.join(spaceWorkspaceDir, 'README.md'), '# GatewayAuditor\r\n');
  fs.writeFileSync(path.join(spaceWorkspaceDir, 'CLAUDE.md'), '# Non-OKF notes\r\n');

  const encodedWorkspaceUri = 'file:///' + spaceWorkspaceDir.replace(/\\/g, '/').replace(/ /g, '%20');
  const spaceLogPath = path.join(spaceBundleDir, 'log.md');
  fs.writeFileSync(
    spaceLogPath,
    [
      '# OKF Bundle Update Log',
      '',
      '- 2026-09-29 — Recorded initial journal anatomy.'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  const spaceConceptPath = path.join(spaceBundleDir, 'interface-journal.md');
  const spaceNowISO = new Date(Date.now() + 2000).toISOString();
  fs.writeFileSync(
    spaceConceptPath,
    [
      '---',
      'type: Log Format',
      'title: GatewayService Journal Anatomy',
      'description: How to read a GatewayService.service journald capture.',
      `resource: ${encodedWorkspaceUri}/GatewayComms.cs`,
      'generated:',
      '  by: claude-code/opus-5.5',
      `  at: ${spaceNowISO}`,
      'sources:',
      '  - id: field-confirmation',
      `    resource: ${encodedWorkspaceUri}/okf/log.md#2026-09-29`,
      '    title: "Log confirmation entry"',
      '    author: human:jdoe',
      '  - id: historical-git-source',
      '    resource: git:323eae6:GatewayService/LegacyGatewayComms.cs',
      '    title: "Historical LegacyGatewayComms.cs removed after 323eae6"',
      '---',
      '',
      '# GatewayService Journal Anatomy',
      'Cross-references [`GatewayComms.cs`](/interface-journal.md), parses with `gateway_journal_parse.py`, and applies `…_2026_09_28_patch.sql`.'
    ].join('\r\n') + '\r\n',
    'utf8'
  );

  const handWrittenIndex = [
    '---',
    'okf_version: 0.2',
    '---',
    '',
    '# GatewayAuditor Knowledge Bundle',
    '',
    '## Concepts',
    '- [GatewayService Journal Anatomy](/interface-journal.md)',
    '',
    '## Not yet specified',
    '',
    'Observed in this directory tree, not yet captured as concepts:',
    '',
    '- `192.0.2.10` — the upstream gateway peer that emitted every duplicate-packet NAK. Which',
    '  device it is, and whether the retransmissions matter, is unestablished.',
    '- `RpcClient.SimulateRouteRequest` — an operator-triggered simulated route request, observed failing with',
    '  `Can not find a route for the requested endpoint.` Its resolution path is undocumented.',
    '- `GatewayComms.cs` — the UDP loop side is still unread in detail,',
    '  only the lookup lines are covered.',
    '- `stale_deleted_auto.py` — Undocumented codebase file.'
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(path.join(spaceBundleDir, 'index.md'), handWrittenIndex, 'utf8');

  execSync('git add . && git commit -m "feat: add space-path bundle with %20 URIs and hand-written frontier notes"', { cwd: tempDir, stdio: 'ignore' });

  // 18a. Lint should report 0 errors and 0 warnings (no false missing resource on %20, #fragment, or git:, and no empty link label '')
  const spaceLintBefore = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: spaceWorkspaceDir }).toString());
  assert.equal(spaceLintBefore.errors.length, 0, 'Lint on %20/fragment/git: bundle must report 0 errors');
  assert.equal(spaceLintBefore.warnings.length, 0, `Lint must report 0 warnings, got: ${JSON.stringify(spaceLintBefore.warnings)}`);

  // 18b. Query --file should resolve %20 resource binding
  const spaceQueryOut = execSync(`node "${scripts.query}" --file GatewayComms.cs`, { cwd: spaceWorkspaceDir }).toString();
  assert.ok(spaceQueryOut.includes('GatewayService Journal Anatomy'), 'okf-query --file must match concept bound via %20-encoded file:// URI');

  // 18c. Maintain must remove only the stale auto-generated bullet, preserve all 3 multi-line hand-written notes intact,
  //      not add README.md/CLAUDE.md or concept-acknowledged gateway_journal_parse.py, and insert log entry at top of bullet-dated log.md
  execSync(`node "${scripts.maintain}"`, { cwd: spaceWorkspaceDir, stdio: 'ignore' });
  const spaceIndexAfter = fs.readFileSync(path.join(spaceBundleDir, 'index.md'), 'utf8');
  assert.ok(!spaceIndexAfter.includes('stale_deleted_auto.py'), 'Maintain must remove stale auto-generated bullet');
  assert.ok(
    spaceIndexAfter.includes('- `192.0.2.10` — the upstream gateway peer that emitted every duplicate-packet NAK. Which\r\n  device it is, and whether the retransmissions matter, is unestablished.'),
    'Maintain must preserve multi-line hand-written note starting with IP address'
  );
  assert.ok(
    spaceIndexAfter.includes('- `RpcClient.SimulateRouteRequest` — an operator-triggered simulated route request, observed failing with\r\n  `Can not find a route for the requested endpoint.` Its resolution path is undocumented.'),
    'Maintain must preserve multi-line hand-written note starting with symbol name'
  );
  assert.ok(
    spaceIndexAfter.includes('- `GatewayComms.cs` — the UDP loop side is still unread in detail,\r\n  only the lookup lines are covered.'),
    'Maintain must preserve multi-line hand-written note starting with covered file path'
  );
  assert.ok(!spaceIndexAfter.includes('Undocumented codebase file.'), 'Maintain must not add %20-bound, concept-mentioned, or README/CLAUDE files as undocumented');

  const spaceLogAfter = fs.readFileSync(spaceLogPath, 'utf8');
  const newHeadingPos = spaceLogAfter.indexOf('## 20');
  const oldBulletPos = spaceLogAfter.indexOf('- 2026-09-29');
  assert.ok(newHeadingPos !== -1 && newHeadingPos < oldBulletPos, 'Maintain must insert new date heading before older bullet-dated log entries');

  // 18d. Subsequent lint --drift must still have 0 warnings (appending to log.md must not cause drift on log.md#2026-09-29 source)
  const spaceLintAfter = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: spaceWorkspaceDir }).toString());
  assert.equal(spaceLintAfter.warnings.length, 0, `Lint after maintain must still have 0 warnings, got: ${JSON.stringify(spaceLintAfter.warnings)}`);
  console.log('✓ %20/fragment/git: URIs, backtick link labels, and hand-written frontier notes verified.');

  // === STEP 19: OKF-UPGRADE --SKILLS MULTI-AGENT SKILL INSTALLER & UPDATER ===
  console.log('Step 19: Testing okf-upgrade --skills multi-agent skill installation (Antigravity, Claude profiles, Codex, Universal)...');
  const fakeHomeDir = path.join(tempDir, 'fake-home');
  fs.mkdirSync(path.join(fakeHomeDir, '.claude-enterprise'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.codex-work'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.agents', 'skills', 'okf'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.claude', 'skills'), { recursive: true });
  // Simulate npx skills directory junction from .claude/skills/okf -> .agents/skills/okf
  fs.symlinkSync(
    path.join(fakeHomeDir, '.agents', 'skills', 'okf'),
    path.join(fakeHomeDir, '.claude', 'skills', 'okf'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  // Pre-seed legacy okf-upgrade, okf-prune, and nested okf-skills directories to verify automatic cleanup during --skills sync
  fs.mkdirSync(path.join(fakeHomeDir, '.gemini', 'config', 'skills', 'okf-upgrade'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.gemini', 'config', 'skills', 'okf-prune'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.gemini', 'config', 'skills', 'okf-skills'), { recursive: true });
  fs.mkdirSync(path.join(fakeHomeDir, '.claude-enterprise', 'skills', 'okf-skills'), { recursive: true });

  const repoRootDir = path.resolve(__dirname, '../..');
  const upgradeSkillsOut = execSync(
    `node "${scripts.maintain}" --upgrade --skills --home "${fakeHomeDir}" --source "${repoRootDir}"`,
    { cwd: tempDir }
  ).toString();

  const expectedAgentDirs = [
    path.join(fakeHomeDir, '.gemini', 'config', 'skills'),
    path.join(fakeHomeDir, '.claude', 'skills'),
    path.join(fakeHomeDir, '.claude-enterprise', 'skills'),
    path.join(fakeHomeDir, '.codex', 'skills'),
    path.join(fakeHomeDir, '.codex-work', 'skills'),
    path.join(fakeHomeDir, '.agents', 'skills')
  ];
  for (const agentSkillDir of expectedAgentDirs) {
    assert.ok(
      fs.existsSync(path.join(agentSkillDir, 'okf-maintain', 'scripts', 'maintain.js')),
      `okf-maintain --upgrade --skills must install okf-maintain into ${agentSkillDir}`
    );
    assert.ok(
      fs.existsSync(path.join(agentSkillDir, 'okf-maintain', 'scripts', 'upgrade.js')),
      `okf-maintain --upgrade --skills must install consolidated upgrade.js inside okf-maintain into ${agentSkillDir}`
    );
    assert.ok(
      fs.existsSync(path.join(agentSkillDir, 'okf-maintain', 'scripts', 'prune.js')),
      `okf-maintain --upgrade --skills must install consolidated prune.js inside okf-maintain into ${agentSkillDir}`
    );
    assert.ok(
      fs.existsSync(path.join(agentSkillDir, 'okf-learn', 'scripts', 'learn.js')),
      `okf-maintain --upgrade --skills must install okf-learn into ${agentSkillDir}`
    );
    assert.ok(
      !fs.existsSync(path.join(agentSkillDir, 'okf-upgrade')),
      `okf-maintain --upgrade --skills must remove legacy okf-upgrade directory from ${agentSkillDir}`
    );
    assert.ok(
      !fs.existsSync(path.join(agentSkillDir, 'okf-prune')),
      `okf-maintain --upgrade --skills must remove legacy okf-prune directory from ${agentSkillDir}`
    );
    assert.ok(
      !fs.existsSync(path.join(agentSkillDir, 'okf-skills')),
      `okf-maintain --upgrade --skills must remove stale nested okf-skills directory from ${agentSkillDir}`
    );
  }
  assert.ok(upgradeSkillsOut.includes('Operation complete'), 'okf-maintain --upgrade --skills should print completion summary');
  console.log('✓ okf-maintain --upgrade --skills synchronized all 7 consolidated skills and removed legacy okf-upgrade/okf-prune directories across Antigravity, Claude profiles, Codex profiles, and Universal directories.');

  // === STEP 20: SKILL EVALUATION IMPROVEMENTS (WINDOWS STEERING PATHS, MEDIA FRONTIER, COMMA RESOURCE SPLIT, AUTO-INDEXING) ===
  console.log('Step 20: Testing skill evaluation improvements (Windows ~/ steering fix, static media exclusion, comma resource split, unindexed concept auto-indexing)...');

  // 20a. Cross-OS portable $HOME/ path & Windows ~/ healing in resolveSkillsBase & inspectAndSyncSteeringFile
  const maintainMod = require(scripts.maintain);
  const simulatedHome = path.join(tempDir, 'sim-home');
  const simulatedSkillsRoot = path.join(simulatedHome, '.gemini', 'config', 'skills');
  const externalWorkspace = path.join(tempDir, 'external-project');
  fs.mkdirSync(path.join(simulatedSkillsRoot, 'okf-query', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(simulatedSkillsRoot, 'okf-maintain', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(simulatedSkillsRoot, 'okf-query', 'scripts', 'query.js'), '// stub\n');
  fs.writeFileSync(path.join(simulatedSkillsRoot, 'okf-maintain', 'scripts', 'maintain.js'), '// stub\n');
  fs.mkdirSync(path.join(externalWorkspace, 'okf', 'concepts'), { recursive: true });

  const winSkillsBase = maintainMod.resolveSkillsBase(externalWorkspace, {
    skillsRoot: simulatedSkillsRoot,
    homeDir: simulatedHome,
    platform: 'win32'
  });
  assert.ok(!winSkillsBase.startsWith('~/'), `Windows resolveSkillsBase must not emit ~/ (got: ${winSkillsBase})`);
  assert.strictEqual(winSkillsBase, '$HOME/.gemini/config/skills/');

  const posixSkillsBase = maintainMod.resolveSkillsBase(externalWorkspace, {
    skillsRoot: simulatedSkillsRoot,
    homeDir: simulatedHome,
    platform: 'linux'
  });
  assert.strictEqual(posixSkillsBase, '$HOME/.gemini/config/skills/');

  const winSteeringPath = path.join(externalWorkspace, 'AGENTS.md');
  fs.writeFileSync(
    winSteeringPath,
    `# Agent Steering\n\n` +
      maintainMod.buildSteeringDirectivesBlock('okf', STEERING_VERSION, '~/.gemini/config/skills/') +
      `\n`
  );
  const winSteeringCheck = maintainMod.inspectAndSyncSteeringFile(
    winSteeringPath,
    externalWorkspace,
    path.join(externalWorkspace, 'okf'),
    STEERING_VERSION,
    true,
    { skillsRoot: simulatedSkillsRoot, homeDir: simulatedHome, platform: 'win32' }
  );
  assert.strictEqual(winSteeringCheck.outdated, true, 'Windows steering file containing node ~/ must be detected as outdated even at matching version');

  const winSteeringSync = maintainMod.inspectAndSyncSteeringFile(
    winSteeringPath,
    externalWorkspace,
    path.join(externalWorkspace, 'okf'),
    STEERING_VERSION,
    false,
    { skillsRoot: simulatedSkillsRoot, homeDir: simulatedHome, platform: 'win32' }
  );
  assert.strictEqual(winSteeringSync.updated, true, 'Windows steering file containing node ~/ must be auto-healed');
  const healedWinSteering = fs.readFileSync(winSteeringPath, 'utf8');
  assert.ok(!healedWinSteering.includes('node ~/'), 'Healed Windows steering file must not contain node ~/');
  assert.ok(healedWinSteering.includes('node "$HOME/.gemini/config/skills/okf-lint/scripts/lint.js"'), 'Healed Windows steering file must use portable quoted $HOME path');

  // 20b. Exclude static media/binary/office/archive assets from frontier & self-heal existing bullets
  fs.mkdirSync(path.join(externalWorkspace, 'data', 'backup'), { recursive: true });
  fs.mkdirSync(path.join(externalWorkspace, 'src'), { recursive: true });
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'watch.jpg'), 'fake-jpg');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'photo.png'), 'fake-png');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'logo.svg'), '<svg></svg>');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'manual.pdf'), 'fake-pdf');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'catalog.xlsx'), 'fake-xlsx');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'archive.zip'), 'fake-zip');
  fs.writeFileSync(path.join(externalWorkspace, 'data', 'backup', 'ticket.pkpass'), 'fake-pkpass');
  fs.writeFileSync(path.join(externalWorkspace, 'src', 'mod_a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(externalWorkspace, 'src', 'mod_b.js'), 'export const b = 2;\n');

  fs.writeFileSync(path.join(externalWorkspace, 'okf', 'log.md'), '# Log\n\n## 2026-10-01\n- Initial bundle.\n');
  fs.writeFileSync(
    path.join(externalWorkspace, 'okf', 'index.md'),
    `# External Project OKF\n\n## Concepts\n\n## Not yet specified\n- \`data/backup/watch.jpg\` — Undocumented codebase file.\n- \`data/backup/catalog.xlsx\` — Undocumented codebase file.\n`
  );

  // 20c. Create a legacy concept with comma-separated resource: (including a deleted file) AND leave it unindexed in index.md
  const commaConceptPath = path.join(externalWorkspace, 'okf', 'concepts', 'comma_resource.md');
  fs.writeFileSync(
    commaConceptPath,
    `---\ntype: Feature\ntitle: Comma Resource Feature\ndescription: Covers mod_a and mod_b.\nstatus: stable\nresource: src/mod_a.js, src/mod_b.js, src/deleted_mod_c.js\ntimestamp: 2026-10-01T00:00:00Z\n---\n# Comma Resource Feature\n\nCovers mod_a and mod_b.\n`
  );

  execSync(`node "${scripts.upgrade}" --bundle "${path.join(externalWorkspace, 'okf')}"`, { cwd: externalWorkspace });
  const upgradedCommaRaw = fs.readFileSync(commaConceptPath, 'utf8');
  assert.ok(upgradedCommaRaw.includes('resource: src/mod_a.js'), 'upgrade.js must set primary resource to first existing file');
  assert.ok(upgradedCommaRaw.includes('- src/mod_b.js'), 'upgrade.js must move second existing file into sources');
  assert.ok(!upgradedCommaRaw.includes('- src/mod_a.js'), 'upgrade.js must NOT duplicate primary resource inside sources');
  assert.ok(!upgradedCommaRaw.includes('deleted_mod_c.js'), 'upgrade.js must NOT add non-existent split files into sources');

  // Verify wayfinder_taxonomy excludes static media assets from frontier
  const extTaxonomy = JSON.parse(
    execSync(`node "${scripts.taxonomy}" --bundle "${path.join(externalWorkspace, 'okf')}"`, { cwd: externalWorkspace }).toString()
  );
  assert.ok(!extTaxonomy.frontier.some(f => /\.(jpg|png|svg|pdf|xlsx|zip|pkpass)$/i.test(f.path || f)), `wayfinder_taxonomy frontier must exclude static media/office/archive assets, got: ${JSON.stringify(extTaxonomy.frontier)}`);

  // 20d. Unindexed active concept detection & auto-indexing in maintain.js
  let extMaintainCheckFailed = false;
  let extMaintainCheckJson = null;
  try {
    execSync(`node "${scripts.maintain}" --bundle "${path.join(externalWorkspace, 'okf')}" --check --json`, { cwd: externalWorkspace, stdio: 'pipe' });
  } catch (err) {
    extMaintainCheckFailed = true;
    extMaintainCheckJson = JSON.parse(err.stdout.toString());
  }
  assert.strictEqual(extMaintainCheckFailed, true, 'maintain --check must fail when an active concept is unindexed or frontier has stale media bullets');
  assert.ok(
    Array.isArray(extMaintainCheckJson.unindexedConcepts) && extMaintainCheckJson.unindexedConcepts.includes('concepts/comma_resource.md'),
    `maintain --check --json must report unindexedConcepts including concepts/comma_resource.md, got: ${JSON.stringify(extMaintainCheckJson)}`
  );

  execSync(`node "${scripts.maintain}" --bundle "${path.join(externalWorkspace, 'okf')}"`, { cwd: externalWorkspace });
  const extIndexAfter = fs.readFileSync(path.join(externalWorkspace, 'okf', 'index.md'), 'utf8');
  assert.ok(!extIndexAfter.includes('watch.jpg'), 'maintain must remove auto-generated .jpg bullet from ## Not yet specified');
  assert.ok(!extIndexAfter.includes('catalog.xlsx'), 'maintain must remove auto-generated .xlsx bullet from ## Not yet specified');
  assert.ok(extIndexAfter.includes('[Comma Resource Feature](/concepts/comma_resource.md)'), 'maintain must auto-index unindexed active concept into index.md');

  const extMaintainAfterJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --bundle "${path.join(externalWorkspace, 'okf')}" --check --json`, { cwd: externalWorkspace }).toString()
  );
  assert.strictEqual(extMaintainAfterJson.inSync, true, 'maintain --check must pass after auto-indexing and media frontier cleanup');
  assert.strictEqual(extMaintainAfterJson.unindexedConcepts.length, 0, 'unindexedConcepts must be empty after maintain');

  } finally {
    cleanupDir(tempDir);
  }
});
