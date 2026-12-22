'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { SCRIPTS, SUITE_VERSION, STEERING_VERSION, createTempDir, initGitRepo, cleanupDir } = require('./helpers.js');

test('OKF lifecycle regressions (Steps 25-32): frontier noise, query --log, verify/reset, v1.9.2-v1.9.5, drift labels', () => {
  const tempDir = createTempDir('okf-lifecycle-regressions-');
  const scripts = SCRIPTS;
  const maintainMod = require(scripts.maintain);
  const wayfinderMod = require(scripts.taxonomy);
  const learnMod = require(scripts.learn);
  const customTelemetryPath = path.join(tempDir, 'reg-telemetry.jsonl');
  const customLearningsPath = path.join(tempDir, 'reg-skill-learnings.jsonl');
  const telEnv = { ...process.env, OKF_TELEMETRY_PATH: customTelemetryPath, OKF_DISABLE_TELEMETRY: '0' };
  const learnEnv = { ...telEnv, OKF_SKILL_LEARNINGS_PATH: customLearningsPath };
  initGitRepo(tempDir);

  try {
  // Step 25: Frontier boilerplate/installer/IDE noise filtering, non-ignored directory acknowledgment,
  // and coalesced single-line okf-maintain log.md entries
  console.log('Step 25: Testing frontier boilerplate filtering and coalesced maintain log entries...');
  assert.equal(maintainMod.isBoilerplateFrontierFile('App/MainForm.Designer.cs'), true);
  assert.equal(maintainMod.isBoilerplateFrontierFile('App/Model.g.cs'), true);
  assert.equal(maintainMod.isBoilerplateFrontierFile('api/proto.pb.go'), true);
  assert.equal(maintainMod.isBoilerplateFrontierFile('api/schema_pb2.py'), true);
  assert.equal(maintainMod.isBoilerplateFrontierFile('src/real_service.cs'), false);
  assert.equal(wayfinderMod.isBoilerplateFrontierFile('App/MainForm.Designer.cs'), true);
  assert.equal(wayfinderMod.isBoilerplateFrontierFile('src/real_service.cs'), false);

  const noiseSandbox = fs.mkdtempSync(path.join(tempDir, 'frontier-noise-'));
  execSync('git init', { cwd: noiseSandbox, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: noiseSandbox, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: noiseSandbox, stdio: 'ignore' });
  for (const rel of [
    'Setup/Debug/app.msi',
    'Setup/Release/app.msi',
    'App/App.csproj',
    'App/App.vdproj',
    'App/MainForm.Designer.cs',
    'App/Model.g.cs',
    'App/Properties/AssemblyInfo.cs',
    'conductor/tracks/t1/plan.md',
    '.nuget/NuGet.targets',
    'package-lock.json',
    'tools/helper.ps1',
    'src/legacy.cs',
    'src/core_engine.cs',
    'src/real_service.cs'
  ]) {
    const abs = path.join(noiseSandbox, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `// fixture ${rel}\n`, 'utf8');
  }
  const noiseBundle = path.join(noiseSandbox, 'okf');
  fs.mkdirSync(path.join(noiseBundle, 'concepts'), { recursive: true });
  fs.writeFileSync(
    path.join(noiseSandbox, 'CLAUDE.md'),
    '# Project\n\n## Knowledge Bundle / OKF\nOld steering.\n\n<!-- okf-steering-version: 1.8.0 -->\n',
    'utf8'
  );
  const pastIso = '2026-09-01T00:00:00Z';
  const noiseConceptPath = path.join(noiseBundle, 'concepts', 'core.md');
  fs.writeFileSync(
    noiseConceptPath,
    `---\ntype: Subsystem\ntitle: Core Engine\ndescription: Core engine.\nresource: src/core_engine.cs\ngenerated:\n  by: Claude/4.6\n  at: ${pastIso}\n---\n# Core\nSee \`tools/\` for helper scripts.\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(noiseBundle, 'index.md'),
    [
      '---',
      'okf_version: "0.2"',
      '---',
      '',
      '# Index',
      '',
      '## Concepts',
      '- [Core Engine](/concepts/core.md)',
      '',
      '## Not yet specified',
      '- `Setup/Debug/app.msi` — Undocumented codebase file.',
      '- `App/MainForm.Designer.cs` — Undocumented codebase file.',
      '- `src/legacy.cs` — Hand-written warning.'
    ].join('\n') + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(noiseBundle, 'log.md'), '# Log\n', 'utf8');
  execSync('git add .', { cwd: noiseSandbox, stdio: 'ignore' });
  execSync('git commit -m "init noise sandbox"', { cwd: noiseSandbox, stdio: 'ignore' });

  // Edit core_engine.cs and core.md so maintain updates steering + concept timestamp + frontier in one run
  const noiseFutureTime = new Date(Date.now() + 5000);
  fs.appendFileSync(path.join(noiseSandbox, 'src', 'core_engine.cs'), '// updated\n', 'utf8');
  fs.utimesSync(path.join(noiseSandbox, 'src', 'core_engine.cs'), noiseFutureTime, noiseFutureTime);
  fs.appendFileSync(noiseConceptPath, '\nUpdated engine notes.\n', 'utf8');

  const wfNoiseOut = JSON.parse(
    execSync(`node "${scripts.taxonomy}"`, { cwd: noiseSandbox }).toString()
  );
  const wfNoisePaths = wfNoiseOut.frontier.map(f => f.path);
  assert.ok(wfNoisePaths.includes('src/real_service.cs'), 'wayfinder frontier must retain real_service.cs');
  for (const excludedRel of [
    'Setup/Debug/app.msi',
    'Setup/Release/app.msi',
    'App/App.csproj',
    'App/App.vdproj',
    'App/MainForm.Designer.cs',
    'App/Model.g.cs',
    'App/Properties/AssemblyInfo.cs',
    'conductor/tracks/t1/plan.md',
    '.nuget/NuGet.targets',
    'package-lock.json'
  ]) {
    assert.ok(!wfNoisePaths.includes(excludedRel), `wayfinder frontier must exclude noisy file ${excludedRel}`);
  }

  assert.equal(
    maintainMod.isAcknowledgedInBundle('tools/helper.ps1', 'See `tools/` for helper scripts.'),
    true,
    'isAcknowledgedInBundle must match non-ignored tools/ directory'
  );

  const noiseMaintainJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --sync-steering --json`, { cwd: noiseSandbox, env: learnEnv }).toString()
  );
  assert.equal(noiseMaintainJson.indexFrontierUpdated, true, 'maintain must self-heal stale boilerplate bullets and add real_service.cs');
  const noiseIndexAfter = fs.readFileSync(path.join(noiseBundle, 'index.md'), 'utf8');
  assert.ok(!noiseIndexAfter.includes('Setup/Debug/app.msi'), 'maintain must remove stale .msi bullet');
  assert.ok(!noiseIndexAfter.includes('App/MainForm.Designer.cs'), 'maintain must remove stale Designer.cs bullet');
  assert.ok(!noiseIndexAfter.includes('tools/helper.ps1'), 'maintain must exclude tools/helper.ps1 acknowledged via tools/');
  assert.ok(!noiseIndexAfter.includes('package-lock.json'), 'maintain must exclude package-lock.json');
  assert.ok(!noiseIndexAfter.includes('conductor/tracks/t1/plan.md'), 'maintain must exclude conductor/ files');
  assert.ok(noiseIndexAfter.includes('- `src/real_service.cs` — Undocumented codebase file.'), 'maintain must keep real_service.cs in frontier');
  assert.ok(noiseIndexAfter.includes('- `src/legacy.cs` — Hand-written warning.'), 'maintain must preserve hand-written frontier notes byte-for-byte');

  const noiseLogLines = fs.readFileSync(path.join(noiseBundle, 'log.md'), 'utf8')
    .split(/\r?\n/)
    .filter(l => l.startsWith('- '));
  assert.equal(noiseLogLines.length, 1, `maintain.js must coalesce steering + timestamps + frontier into 1 log line, got: ${JSON.stringify(noiseLogLines)}`);
  assert.ok(
    noiseLogLines[0].startsWith('- `okf-maintain`:') &&
    noiseLogLines[0].includes('steering `CLAUDE.md`') &&
    noiseLogLines[0].includes('timestamps (1)') &&
    noiseLogLines[0].includes('frontier (+1 new, -2 removed,'),
    `Coalesced log line missing expected segments: ${noiseLogLines[0]}`
  );

  // Step 26: okf-query --log / --include-log, okf-learn read-only Q&A gate alignment, and bundle concept size hygiene
  console.log('Step 26: Testing okf-query --log/--include-log and okf-learn read-only gate alignment...');
  const logQuerySandbox = fs.mkdtempSync(path.join(tempDir, 'log-query-'));
  const logQueryBundle = path.join(logQuerySandbox, 'docs', 'okf');
  fs.mkdirSync(path.join(logQueryBundle, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(logQueryBundle, 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n- [Core](/concepts/core.md)\n', 'utf8');
  fs.writeFileSync(
    path.join(logQueryBundle, 'concepts', 'core.md'),
    '---\ntype: Subsystem\ntitle: Core Subsystem\ndescription: Core runtime.\nresource: src/core.js\n---\n# Core\nHandles core runtime.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(logQueryBundle, 'log.md'),
    [
      '# Change Log',
      '',
      'Newest entries at the bottom.',
      '',
      '## 2026-08-01',
      '- Initial core setup.',
      '',
      '## 2026-09-15',
      '- Fixed quorum_failover_trap when secondary node restarts mid-handshake.',
      '',
      '## 2026-11-20',
      '- Added core health metric.'
    ].join('\n') + '\n',
    'utf8'
  );

  const recentLogOut = execSync(`node "${scripts.query}" --log 2`, { cwd: logQuerySandbox }).toString();
  assert.ok(recentLogOut.includes('=== OKF RECENT LOG (2 date(s)) ==='), 'query --log 2 must print recent log header');
  assert.ok(
    recentLogOut.indexOf('## 2026-11-20') !== -1 &&
    recentLogOut.indexOf('## 2026-09-15') !== -1 &&
    recentLogOut.indexOf('## 2026-11-20') < recentLogOut.indexOf('## 2026-09-15'),
    'query --log 2 must order newest dates first'
  );
  assert.ok(!recentLogOut.includes('## 2026-08-01'), 'query --log 2 must omit older sections beyond N=2');

  const searchWithLogOut = execSync(`node "${scripts.query}" --search "core" --include-log`, { cwd: logQuerySandbox }).toString();
  assert.ok(searchWithLogOut.includes('=== OKF CONTEXT BLOCK'), 'query --search --include-log must return matching concepts');
  assert.ok(searchWithLogOut.includes('=== MATCHING LOG ENTRIES'), 'query --search --include-log must append matching log entries');

  const logOnlyTelPath = path.join(tempDir, 'log-query-tel.jsonl');
  const logOnlyOut = execSync(`node "${scripts.query}" --search "quorum_failover_trap" --include-log`, {
    cwd: logQuerySandbox,
    env: { ...process.env, OKF_TELEMETRY_PATH: logOnlyTelPath, OKF_DISABLE_TELEMETRY: '0' }
  }).toString();
  assert.ok(logOnlyOut.includes('=== MATCHING LOG ENTRIES') && logOnlyOut.includes('quorum_failover_trap'), 'query --search --include-log must fall back to matching log entries when 0 concepts match');
  const logOnlyTelLines = fs.readFileSync(logOnlyTelPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  const lastLogTel = logOnlyTelLines[logOnlyTelLines.length - 1];
  assert.ok(lastLogTel.matchCount >= 1 && !lastLogTel.anomalies.includes('query_miss'), 'log-only --include-log hit must not emit query_miss telemetry');

  // Verify okf-learn read-only Q&A sessionStartLint exemption & cd .../okf shell read grounding
  const roClaudeBrain = path.join(tempDir, 'ro-claude-brain');
  const roClaudeProj = path.join(roClaudeBrain, 'projects', 'workspace-webapp');
  fs.mkdirSync(roClaudeProj, { recursive: true });
  const roSessionId = '00000000-0000-4000-8000-0000000000f1';
  const roRecords = [
    { type: 'user', timestamp: '2026-11-20T10:00:00Z', cwd: '/workspace/webapp', sessionId: roSessionId, message: { role: 'user', content: 'How does auth work?' } },
    { type: 'assistant', timestamp: '2026-11-20T10:00:02Z', sessionId: roSessionId, message: { id: 'ro-m1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'cd "/workspace/webapp/okf" && ls && head -c 4000 index.md' } }] } },
    { type: 'user', timestamp: '2026-11-20T10:00:03Z', sessionId: roSessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '# OKF Index' }] } },
    { type: 'assistant', timestamp: '2026-11-20T10:00:05Z', sessionId: roSessionId, message: { id: 'ro-m2', role: 'assistant', content: [{ type: 'text', text: 'Per webapp/okf/overview.md, tokens expire in 15m.' }] } },
    { type: 'user', timestamp: '2026-11-20T10:01:00Z', sessionId: roSessionId, message: { role: 'user', content: 'Got it, thanks.' } },
    { type: 'assistant', timestamp: '2026-11-20T10:01:02Z', sessionId: roSessionId, message: { id: 'ro-m3', role: 'assistant', content: [{ type: 'text', text: 'Happy to help.' }] } }
  ];
  fs.writeFileSync(path.join(roClaudeProj, `${roSessionId}.jsonl`), roRecords.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const roEval = JSON.parse(
    execSync(`node "${scripts.learn}" ${roSessionId} --brain-dir "${roClaudeBrain}" --json`, {
      cwd: tempDir,
      env: { ...learnEnv, OKF_TELEMETRY_PATH: path.join(tempDir, 'empty-ro-tel.jsonl') }
    }).toString()
  );
  assert.equal(roEval.conversation.gateCompliance.sessionStartLint, true, 'Read-only Q&A session without file edits must satisfy sessionStartLint');
  assert.equal(roEval.conversation.gateCompliance.preWorkQueries, 1, 'cd .../okf && head index.md must count toward preWorkQueries');
  assert.ok(roEval.conversation.gateCompliance.conceptCitations >= 1, 'Citation of webapp/okf/overview.md must count toward conceptCitations');
  assert.equal(roEval.conversation.gateCompliance.preCompletionMaintain, true, 'Read-only Q&A session must satisfy preCompletionMaintain');
  assert.equal(roEval.conversation.gateCompliance.scorePercent, 100, 'Read-only Q&A session with bundle read + citation must score 100%');

  const maintainConceptBody = fs.readFileSync(path.resolve(__dirname, '../../docs/okf/concepts/okf-maintain-skill.md'), 'utf8')
    .replace(/^---[\s\S]*?---\r?\n?/, '');
  assert.ok(maintainConceptBody.length < 12000, `docs/okf/concepts/okf-maintain-skill.md body must stay under 12KB (got ${maintainConceptBody.length} chars)`);

  // Step 27: --verify default actor trust-tier integrity, workspace-scoped okf-learn discovery, and --reset archive backup
  console.log('Step 27: Testing --verify default actor, workspace-scoped okf-learn, and --reset archive...');
  const verifySandbox = fs.mkdtempSync(path.join(tempDir, 'verify-trust-'));
  execSync('git init', { cwd: verifySandbox, stdio: 'ignore' });
  execSync('git config user.name "Test Developer"', { cwd: verifySandbox, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: verifySandbox, stdio: 'ignore' });
  const verifyBundle = path.join(verifySandbox, 'okf');
  fs.mkdirSync(path.join(verifyBundle, 'concepts'), { recursive: true });
  fs.mkdirSync(path.join(verifySandbox, 'src'), { recursive: true });
  fs.writeFileSync(path.join(verifySandbox, 'src', 'svc.js'), 'export const ok = true;\n', 'utf8');
  fs.writeFileSync(path.join(verifyBundle, 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n- [Svc](/concepts/svc.md)\n', 'utf8');
  fs.writeFileSync(path.join(verifyBundle, 'log.md'), '# Log\n', 'utf8');
  fs.writeFileSync(
    path.join(verifyBundle, 'concepts', 'svc.md'),
    '---\ntype: Service\ntitle: Svc\ndescription: Service.\nresource: src/svc.js\ngenerated:\n  by: Claude/4.6\n  at: 2026-10-01T00:00:00Z\n---\n# Svc\nService.\n',
    'utf8'
  );
  const defaultVerifyOut = JSON.parse(
    execSync(`node "${scripts.maintain}" --verify concepts/svc.md --json`, { cwd: verifySandbox }).toString()
  );
  assert.equal(defaultVerifyOut.verifierActor, 'process:okf-maintain', '--verify without --by must default to process:okf-maintain');
  assert.equal(defaultVerifyOut.results[0].trustTier, 'machine-confirmed', '--verify without --by must produce machine-confirmed, never human-reviewed');

  const humanVerifyOut = JSON.parse(
    execSync(`node "${scripts.maintain}" --verify concepts/svc.md --by human:alice --json`, { cwd: verifySandbox }).toString()
  );
  assert.equal(humanVerifyOut.results[0].trustTier, 'human-reviewed', 'Explicit --by human:<id> must produce human-reviewed');

  // Workspace-scoped okf-learn discovery (--workspace vs --all-workspaces)
  const scopedBrain = path.join(tempDir, 'scoped-learn-brain');
  const alphaProjDir = path.join(scopedBrain, 'projects', 'workspace-alpha-app');
  const betaProjDir = path.join(scopedBrain, 'projects', 'workspace-beta-app');
  fs.mkdirSync(alphaProjDir, { recursive: true });
  fs.mkdirSync(betaProjDir, { recursive: true });
  const alphaId = '00000000-0000-4000-8000-0000000000a1';
  const betaId = '00000000-0000-4000-8000-0000000000b2';
  const makeSession = (sid, ws, baseIso) => [
    { type: 'user', timestamp: `${baseIso}:00Z`, cwd: ws, sessionId: sid, message: { role: 'user', content: 'Inspect module' } },
    { type: 'assistant', timestamp: `${baseIso}:02Z`, sessionId: sid, message: { id: `${sid}-1`, role: 'assistant', content: [{ type: 'text', text: 'Checking.' }] } },
    { type: 'user', timestamp: `${baseIso}:10Z`, cwd: ws, sessionId: sid, message: { role: 'user', content: 'Check config' } },
    { type: 'assistant', timestamp: `${baseIso}:12Z`, sessionId: sid, message: { id: `${sid}-2`, role: 'assistant', content: [{ type: 'text', text: 'Reviewed.' }] } },
    { type: 'user', timestamp: `${baseIso}:20Z`, cwd: ws, sessionId: sid, message: { role: 'user', content: 'Done' } },
    { type: 'assistant', timestamp: `${baseIso}:22Z`, sessionId: sid, message: { id: `${sid}-3`, role: 'assistant', content: [{ type: 'text', text: 'All set.' }] } }
  ].map(r => JSON.stringify(r)).join('\n') + '\n';
  const alphaWs = path.join(tempDir, 'alpha-app');
  const betaWs = path.join(tempDir, 'beta-app');
  fs.writeFileSync(path.join(alphaProjDir, `${alphaId}.jsonl`), makeSession(alphaId, alphaWs, '2026-11-10T10:00'), 'utf8');
  fs.writeFileSync(path.join(betaProjDir, `${betaId}.jsonl`), makeSession(betaId, betaWs, '2026-11-12T10:00'), 'utf8');

  const scopedAlphaEval = JSON.parse(
    execSync(`node "${scripts.learn}" --latest --brain-dir "${scopedBrain}" --workspace "${alphaWs}" --json`, {
      cwd: tempDir,
      env: { ...learnEnv, OKF_TELEMETRY_PATH: path.join(tempDir, 'empty-scoped-tel.jsonl') }
    }).toString()
  );
  assert.equal(scopedAlphaEval.conversation.conversationId, alphaId, 'okf-learn --workspace must select matching workspace transcript instead of newer unrelated session');

  const allWsEval = JSON.parse(
    execSync(`node "${scripts.learn}" --latest --brain-dir "${scopedBrain}" --all-workspaces --json`, {
      cwd: tempDir,
      env: { ...learnEnv, OKF_TELEMETRY_PATH: path.join(tempDir, 'empty-scoped-tel.jsonl') }
    }).toString()
  );
  assert.equal(allWsEval.conversation.conversationId, betaId, 'okf-learn --all-workspaces must evaluate newest session across all workspaces');

  // Non-destructive --reset archiving to *.prev.jsonl
  const archiveDir = path.join(tempDir, 'reset-archive-test');
  fs.mkdirSync(archiveDir, { recursive: true });
  const arcTel = path.join(archiveDir, 'telemetry.jsonl');
  const arcNotes = path.join(archiveDir, 'skill-learnings.jsonl');
  const arcState = path.join(archiveDir, 'learn-state.json');
  fs.writeFileSync(arcTel, '{"skill":"okf-query","anomalies":["query_miss"]}\n', 'utf8');
  fs.writeFileSync(arcNotes, '{"skill":"okf-query","message":"keep me"}\n', 'utf8');
  const arcResetJson = JSON.parse(
    execSync(`node "${scripts.learn}" --reset --telemetry "${arcTel}" --learnings "${arcNotes}" --state "${arcState}" --json`, { cwd: tempDir }).toString()
  );
  assert.equal(fs.readFileSync(arcTel, 'utf8'), '', 'Active telemetry.jsonl must be cleared after --reset');
  assert.equal(fs.readFileSync(arcNotes, 'utf8'), '', 'Active skill-learnings.jsonl must be cleared after --reset');
  assert.ok(arcResetJson.archivedTelemetryPath && fs.existsSync(arcResetJson.archivedTelemetryPath), '--reset must archive telemetry to telemetry.prev.jsonl');
  assert.ok(arcResetJson.archivedLearningsPath && fs.existsSync(arcResetJson.archivedLearningsPath), '--reset must archive learnings to skill-learnings.prev.jsonl');
  assert.ok(fs.readFileSync(arcResetJson.archivedTelemetryPath, 'utf8').includes('query_miss'), 'Archived telemetry.prev.jsonl must retain prior events');
  assert.ok(fs.readFileSync(arcResetJson.archivedLearningsPath, 'utf8').includes('keep me'), 'Archived skill-learnings.prev.jsonl must retain prior notes');

  // Step 28: v1.9.2 regressions (--check --sync-steering hint, upgrade.js default process:okf-upgrade actor, decoupled STEERING_VERSION)
  console.log('\nStep 28: Verifying v1.9.2 steering-version decoupling, maintain --check message, and upgrade.js default actor...');
  const v192Sandbox = fs.mkdtempSync(path.join(tempDir, 'v192-sandbox-'));
  const v192Bundle = path.join(v192Sandbox, 'docs', 'okf');
  fs.mkdirSync(path.join(v192Bundle, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(v192Sandbox, 'AGENTS.md'), '# Agents\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.8.0 -->\n');
  fs.writeFileSync(path.join(v192Sandbox, 'src.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(v192Bundle, 'index.md'), '---\nokf_version: 0.2\n---\n\n# Index\n- [Core](concepts/core.md)\n');
  fs.writeFileSync(
    path.join(v192Bundle, 'concepts', 'core.md'),
    `---\ntype: Subsystem\ntitle: Core\nresource: src.js\ngenerated:\n  by: process:okf-maintain\n  at: ${new Date().toISOString()}\n---\nCore subsystem.\n`
  );
  fs.writeFileSync(path.join(v192Bundle, 'log.md'), '# Change Log\n');

  // 28a: maintain --check outdated steering message must point to --sync-steering (after user approval)
  let checkOut = '';
  let checkExitedNonZero = false;
  try {
    execSync(`node "${scripts.maintain}" --check`, { cwd: v192Sandbox, stdio: 'pipe' });
  } catch (e) {
    checkExitedNonZero = true;
    checkOut = (e.stdout ? e.stdout.toString() : '') + (e.stderr ? e.stderr.toString() : '');
  }
  assert.equal(checkExitedNonZero, true, 'maintain --check must exit non-zero on outdated steering');
  assert.ok(checkOut.includes('--sync-steering'), 'maintain --check outdated steering output must mention --sync-steering');
  assert.ok(checkOut.includes('user approval'), 'maintain --check outdated steering output must mention user approval');

  // 28c: decoupled STEERING_VERSION produces 0 lint warnings even when SUITE_VERSION is newer
  fs.writeFileSync(
    path.join(v192Sandbox, 'AGENTS.md'),
    `# Agents\n\n${maintainMod.buildSteeringDirectivesBlock('docs/okf', STEERING_VERSION, '')}\n`
  );
  const decoupledLintOut = execSync(`node "${scripts.lint}" --json`, { cwd: v192Sandbox }).toString();
  const decoupledLintJson = JSON.parse(decoupledLintOut);
  assert.equal(decoupledLintJson.errors.length, 0, 'Decoupled STEERING_VERSION sandbox must have 0 lint errors');
  assert.equal(decoupledLintJson.warnings.length, 0, `AGENTS.md at STEERING_VERSION (${STEERING_VERSION}) must produce 0 lint warnings even when SUITE_VERSION is ${SUITE_VERSION}`);

  // 28b: upgrade.js legacy timestamp migration defaults generated.by to process:okf-upgrade, and respects explicit --user
  const v192UpgradeSandbox = fs.mkdtempSync(path.join(tempDir, 'v192-upgrade-'));
  const v192UpBundle = path.join(v192UpgradeSandbox, 'okf');
  fs.mkdirSync(path.join(v192UpBundle, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(v192UpBundle, 'index.md'), '# Legacy Index\n- [First](concepts/first.md)\n');
  fs.writeFileSync(path.join(v192UpBundle, 'log.md'), '# Log\n');
  fs.writeFileSync(
    path.join(v192UpBundle, 'concepts', 'first.md'),
    '---\ntype: Concept\ntitle: First Legacy Concept\ntimestamp: 2026-01-01T00:00:00Z\n---\nLegacy concept 1.\n'
  );
  execSync(`node "${scripts.upgrade}" --bundle okf`, { cwd: v192UpgradeSandbox, stdio: 'ignore' });
  const firstUpgraded = fs.readFileSync(path.join(v192UpBundle, 'concepts', 'first.md'), 'utf8');
  assert.ok(firstUpgraded.includes('by: process:okf-upgrade'), 'upgrade.js without --user must default generated.by to process:okf-upgrade');
  assert.ok(!firstUpgraded.includes('by: human:'), 'upgrade.js without --user must NOT fabricate human: actor');

  fs.writeFileSync(
    path.join(v192UpBundle, 'concepts', 'second.md'),
    '---\ntype: Concept\ntitle: Second Legacy Concept\ntimestamp: 2026-01-02T00:00:00Z\n---\nLegacy concept 2.\n'
  );
  execSync(`node "${scripts.upgrade}" --bundle okf --user alice`, { cwd: v192UpgradeSandbox, stdio: 'ignore' });
  const secondUpgraded = fs.readFileSync(path.join(v192UpBundle, 'concepts', 'second.md'), 'utf8');
  assert.ok(secondUpgraded.includes('by: human:alice'), 'upgrade.js with --user alice must stamp generated.by as human:alice');

  // Step 29: v1.9.4 regressions (anchored heading guard, portable $HOME skills base, shared path preservation)
  console.log('Step 29: Verifying v1.9.4 steering heading-anchor guard and portable $HOME skills-base resolution...');
  const v194Sandbox = fs.mkdtempSync(path.join(tempDir, 'v194-steering-'));
  const v194Bundle = path.join(v194Sandbox, 'okf');
  fs.mkdirSync(path.join(v194Bundle, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(v194Bundle, 'index.md'), '# Acme App Index\n- [Core](concepts/core.md)\n');
  fs.writeFileSync(path.join(v194Bundle, 'log.md'), '# Log\n');
  fs.writeFileSync(
    path.join(v194Bundle, 'concepts', 'core.md'),
    `---\ntype: Concept\ntitle: Core\ngenerated:\n  by: process:test\n  at: ${new Date().toISOString()}\n---\nCore component.\n`
  );

  // 29a: Refuse replacement when ### headings or custom sections sit inside the target span
  const v194Agents = path.join(v194Sandbox, 'AGENTS.md');
  const customH3Steering = [
    '# Acme App Steering',
    '',
    '### Pre-Work Grounding Gate',
    'Custom grounding rules.',
    '',
    '### Architecture Notes',
    'Hand-written section that must not be deleted.',
    '',
    '### Pre-Completion Verification Gate',
    'Custom completion rules.',
    '',
    '<!-- okf-steering-version: 1.8.0 -->',
    ''
  ].join('\n');
  fs.writeFileSync(v194Agents, customH3Steering);
  const customH3Res = maintainMod.inspectAndSyncSteeringFile(
    v194Agents,
    v194Sandbox,
    v194Bundle,
    STEERING_VERSION,
    false
  );
  assert.strictEqual(customH3Res.updated, false, 'inspectAndSyncSteeringFile must refuse replacement on ### headings with custom sections');
  assert.strictEqual(customH3Res.skippedCustomContent, true, 'inspectAndSyncSteeringFile must flag skippedCustomContent');
  assert.ok(customH3Res.unexpectedHeadings.includes('### Pre-Work Grounding Gate'), 'unexpectedHeadings must include ### Pre-Work Grounding Gate');
  assert.ok(customH3Res.unexpectedHeadings.includes('### Architecture Notes'), 'unexpectedHeadings must include ### Architecture Notes');
  assert.strictEqual(fs.readFileSync(v194Agents, 'utf8'), customH3Steering, 'Refused steering file must remain byte-for-byte unchanged');

  const syncSkipCliOut = execSync(`node "${scripts.maintain}" --sync-steering`, { cwd: v194Sandbox }).toString();
  assert.ok(syncSkipCliOut.includes('Skipped') && syncSkipCliOut.includes('### Architecture Notes'), 'maintain --sync-steering CLI must report skipped custom headings');
  assert.strictEqual(fs.readFileSync(v194Agents, 'utf8'), customH3Steering, 'maintain --sync-steering CLI must leave custom-heading steering file untouched');

  const customSectionTaggedPath = path.join(v194Sandbox, 'CLAUDE.md');
  const customSectionTagged = [
    '# Acme App',
    '',
    '## Knowledge Bundle / OKF',
    'Intro.',
    '',
    '## Local Rules',
    'Keep this section intact.',
    '',
    '<!-- okf-steering-version: 1.8.0 -->',
    ''
  ].join('\n');
  fs.writeFileSync(customSectionTaggedPath, customSectionTagged);
  const customTaggedRes = maintainMod.inspectAndSyncSteeringFile(
    customSectionTaggedPath,
    v194Sandbox,
    v194Bundle,
    STEERING_VERSION,
    false
  );
  assert.strictEqual(customTaggedRes.skippedCustomContent, true, '## Knowledge Bundle block with ## Local Rules before version tag must refuse replacement');
  assert.ok(customTaggedRes.unexpectedHeadings.includes('## Local Rules'), 'unexpectedHeadings must include ## Local Rules');
  assert.strictEqual(fs.readFileSync(customSectionTaggedPath, 'utf8'), customSectionTagged, 'CLAUDE.md with ## Local Rules must stay unchanged');

  const customSectionUntaggedPath = path.join(v194Sandbox, 'GEMINI.md');
  const customSectionUntagged = [
    '# Acme App',
    '',
    '## Knowledge Bundle / OKF',
    'Intro without version tag.',
    '',
    '## Local Rules',
    'Untagged custom section.',
    ''
  ].join('\n');
  fs.writeFileSync(customSectionUntaggedPath, customSectionUntagged);
  const customUntaggedRes = maintainMod.inspectAndSyncSteeringFile(
    customSectionUntaggedPath,
    v194Sandbox,
    v194Bundle,
    STEERING_VERSION,
    false
  );
  assert.strictEqual(customUntaggedRes.skippedCustomContent, true, 'Untagged ## Knowledge Bundle block followed by ## Local Rules must refuse replacement');
  assert.ok(customUntaggedRes.unexpectedHeadings.includes('## Local Rules'), 'Untagged custom section must report ## Local Rules');
  assert.strictEqual(fs.readFileSync(customSectionUntaggedPath, 'utf8'), customSectionUntagged, 'GEMINI.md with untagged ## Local Rules must stay unchanged');

  // 29b: Preserve existing valid skills base vs. profile-specific invoking directory
  const v194Home = fs.mkdtempSync(path.join(tempDir, 'v194-home-'));
  const universalSkills = path.join(v194Home, '.agents', 'skills');
  const claudeWorkSkills = path.join(v194Home, '.claude-work', 'skills');
  for (const sDir of [universalSkills, claudeWorkSkills]) {
    fs.mkdirSync(path.join(sDir, 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(sDir, 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(sDir, 'okf-query', 'scripts', 'query.js'), '// stub\n');
    fs.writeFileSync(path.join(sDir, 'okf-maintain', 'scripts', 'maintain.js'), '// stub\n');
  }
  const v194Ws = fs.mkdtempSync(path.join(tempDir, 'v194-ws-'));
  const v194WsBundle = path.join(v194Ws, 'okf');
  fs.mkdirSync(path.join(v194WsBundle, 'concepts'), { recursive: true });

  const posixSharedBlock = maintainMod.buildSteeringDirectivesBlock('okf', '1.8.0', '~/.agents/skills/');
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'linux',
      existingContent: posixSharedBlock
    }),
    '~/.agents/skills/',
    'POSIX sync from profile dir must preserve valid ~/.agents/skills/ base'
  );
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'win32',
      existingContent: posixSharedBlock
    }),
    '$HOME/.agents/skills/',
    'Windows sync of ~/.agents/skills/ from profile dir must upgrade ~/ to $HOME/ while preserving .agents/skills/'
  );

  const dollarHomeSharedBlock = maintainMod.buildSteeringDirectivesBlock('okf', '1.8.0', '$HOME/.agents/skills/');
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'linux',
      existingContent: dollarHomeSharedBlock
    }),
    '$HOME/.agents/skills/',
    'Linux sync must preserve existing $HOME/.agents/skills/'
  );
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'win32',
      existingContent: dollarHomeSharedBlock
    }),
    '$HOME/.agents/skills/',
    'Windows sync must preserve existing $HOME/.agents/skills/'
  );

  const wsLocalSkills = path.join(v194Ws, '.agents', 'skills');
  fs.mkdirSync(path.join(wsLocalSkills, 'okf-query', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(wsLocalSkills, 'okf-maintain', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(wsLocalSkills, 'okf-query', 'scripts', 'query.js'), '// stub\n');
  fs.writeFileSync(path.join(wsLocalSkills, 'okf-maintain', 'scripts', 'maintain.js'), '// stub\n');
  const wsLocalBlock = maintainMod.buildSteeringDirectivesBlock('okf', '1.8.0', '.agents/skills/');
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'win32',
      existingContent: wsLocalBlock
    }),
    '.agents/skills/',
    'Sync from profile dir must preserve valid workspace-local .agents/skills/ base'
  );

  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'win32'
    }),
    '$HOME/.agents/skills/',
    'New steering block invoked from profile dir must prefer shared $HOME/.agents/skills/ when installed'
  );
  const missingExistingBlock = maintainMod.buildSteeringDirectivesBlock('okf', '1.8.0', '$HOME/.missing/skills/');
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: claudeWorkSkills,
      homeDir: v194Home,
      platform: 'linux',
      existingContent: missingExistingBlock
    }),
    '$HOME/.agents/skills/',
    'Missing existing skills base must fall back to shared $HOME/.agents/skills/ when installed'
  );

  const noUniversalHome = fs.mkdtempSync(path.join(tempDir, 'v194-nouniv-'));
  const soloProfileSkills = path.join(noUniversalHome, '.claude-work', 'skills');
  fs.mkdirSync(path.join(soloProfileSkills, 'okf-query', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(soloProfileSkills, 'okf-maintain', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(soloProfileSkills, 'okf-query', 'scripts', 'query.js'), '// stub\n');
  fs.writeFileSync(path.join(soloProfileSkills, 'okf-maintain', 'scripts', 'maintain.js'), '// stub\n');
  assert.strictEqual(
    maintainMod.resolveSkillsBase(v194Ws, {
      skillsRoot: soloProfileSkills,
      homeDir: noUniversalHome,
      platform: 'win32'
    }),
    '$HOME/.claude-work/skills/',
    'When .agents/skills is absent, resolveSkillsBase must fall back to $HOME/.claude-work/skills/'
  );

  // 29c: Detect and heal hardcoded per-user absolute paths (Windows & POSIX)
  const { auditSteeringNotices } = require('../../okf-lint/scripts/lib/steering-audit.js');
  const winHardcodedWs = fs.mkdtempSync(path.join(tempDir, 'v194-hardcoded-win-'));
  const winHardcodedFile = path.join(winHardcodedWs, 'AGENTS.md');
  fs.writeFileSync(
    winHardcodedFile,
    `# Acme App\n\n${maintainMod.buildSteeringDirectivesBlock('okf', STEERING_VERSION, 'C:/Users/jdoe/.claude-work/skills/')}\n`
  );
  const winHardcodedCheck = maintainMod.inspectAndSyncSteeringFile(
    winHardcodedFile,
    winHardcodedWs,
    path.join(winHardcodedWs, 'okf'),
    STEERING_VERSION,
    true,
    { skillsRoot: claudeWorkSkills, homeDir: v194Home, platform: 'win32' }
  );
  assert.strictEqual(winHardcodedCheck.outdated, true, 'Hardcoded C:/Users/jdoe path must be detected as outdated');
  const winAuditWarnings = auditSteeringNotices(winHardcodedWs, STEERING_VERSION);
  assert.ok(
    winAuditWarnings.some(w => w.includes('hardcoded per-user skills path')),
    'auditSteeringNotices must warn on hardcoded per-user skills paths'
  );
  const winHardcodedSync = maintainMod.inspectAndSyncSteeringFile(
    winHardcodedFile,
    winHardcodedWs,
    path.join(winHardcodedWs, 'okf'),
    STEERING_VERSION,
    false,
    { skillsRoot: claudeWorkSkills, homeDir: v194Home, platform: 'win32' }
  );
  assert.strictEqual(winHardcodedSync.updated, true, 'Hardcoded C:/Users/jdoe path must be healed');
  const healedWinHardcoded = fs.readFileSync(winHardcodedFile, 'utf8');
  assert.ok(!healedWinHardcoded.includes('C:/Users/jdoe'), 'Healed steering file must not retain C:/Users/jdoe');
  assert.ok(healedWinHardcoded.includes('node "$HOME/.agents/skills/okf-lint/scripts/lint.js"'), 'Healed Windows steering file must use shared portable $HOME/.agents/skills');

  const posixHardcodedWs = fs.mkdtempSync(path.join(tempDir, 'v194-hardcoded-posix-'));
  const posixHardcodedFile = path.join(posixHardcodedWs, 'AGENTS.md');
  fs.writeFileSync(
    posixHardcodedFile,
    `# Acme App\n\n${maintainMod.buildSteeringDirectivesBlock('okf', STEERING_VERSION, '/Users/jdoe/.claude-work/skills/')}\n`
  );
  assert.strictEqual(
    maintainMod.inspectAndSyncSteeringFile(
      posixHardcodedFile,
      posixHardcodedWs,
      path.join(posixHardcodedWs, 'okf'),
      STEERING_VERSION,
      true,
      { skillsRoot: claudeWorkSkills, homeDir: v194Home, platform: 'linux' }
    ).outdated,
    true,
    'Hardcoded /Users/jdoe path must be detected as outdated'
  );
  const posixHardcodedSync = maintainMod.inspectAndSyncSteeringFile(
    posixHardcodedFile,
    posixHardcodedWs,
    path.join(posixHardcodedWs, 'okf'),
    STEERING_VERSION,
    false,
    { skillsRoot: claudeWorkSkills, homeDir: v194Home, platform: 'linux' }
  );
  assert.strictEqual(posixHardcodedSync.updated, true, 'Hardcoded /Users/jdoe path must be healed');
  const healedPosixHardcoded = fs.readFileSync(posixHardcodedFile, 'utf8');
  assert.ok(!healedPosixHardcoded.includes('/Users/jdoe'), 'Healed POSIX steering file must not retain /Users/jdoe');
  assert.ok(healedPosixHardcoded.includes('node "$HOME/.agents/skills/okf-lint/scripts/lint.js"'), 'Healed POSIX steering file must use shared portable $HOME/.agents/skills');

  // 29d: Inverted version-before-heading ordering must refuse replacement without duplicating the block
  const invertedWs = fs.mkdtempSync(path.join(tempDir, 'v194-inverted-'));
  const invertedFile = path.join(invertedWs, 'AGENTS.md');
  const invertedContent = [
    '# Acme App',
    '',
    '<!-- okf-steering-version: 1.8.0 -->',
    '',
    maintainMod.buildSteeringDirectivesBlock('okf', '1.8.0', '$HOME/.agents/skills/').replace(/\n<!-- okf-steering-version:[\s\S]*$/, ''),
    ''
  ].join('\n');
  fs.writeFileSync(invertedFile, invertedContent);
  const invertedRes = maintainMod.inspectAndSyncSteeringFile(
    invertedFile,
    invertedWs,
    path.join(invertedWs, 'okf'),
    STEERING_VERSION,
    false
  );
  assert.strictEqual(invertedRes.updated, false, 'Inverted version tag before OKF heading must refuse replacement');
  assert.strictEqual(invertedRes.skippedCustomContent, true, 'Inverted version tag before OKF heading must flag skippedCustomContent');
  assert.strictEqual(fs.readFileSync(invertedFile, 'utf8'), invertedContent, 'Inverted steering file must remain unchanged with no duplicate block');

  // 29e: extractExistingSkillsBase & auditSteeringNotices must ignore fenced code blocks and earlier unrelated examples
  const fencedExampleContent = [
    '# Acme App',
    '',
    '```bash',
    'node /opt/other/okf-query/scripts/query.js --search example',
    'node C:/Users/jdoe/.claude-work/skills/okf-lint/scripts/lint.js --drift',
    '```',
    '',
    'For ad-hoc demos run `node /opt/other/okf-query/scripts/query.js --search demo`.',
    '',
    maintainMod.buildSteeringDirectivesBlock('okf', STEERING_VERSION, '$HOME/.agents/skills/'),
    ''
  ].join('\n');
  assert.strictEqual(
    maintainMod.extractExistingSkillsBase(fencedExampleContent),
    '$HOME/.agents/skills/',
    'extractExistingSkillsBase must scope to the non-fenced steering block instead of earlier examples'
  );
  const fencedLintWs = fs.mkdtempSync(path.join(tempDir, 'v194-fenced-lint-'));
  fs.writeFileSync(path.join(fencedLintWs, 'AGENTS.md'), fencedExampleContent);
  assert.deepStrictEqual(
    auditSteeringNotices(fencedLintWs, STEERING_VERSION, { platform: 'win32' }),
    [],
    'auditSteeringNotices must ignore hardcoded paths inside fenced code blocks'
  );

  // 29f: auditSteeringNotices win32 ~/ parity check
  const winTildeLintWs = fs.mkdtempSync(path.join(tempDir, 'v194-wintilde-lint-'));
  fs.writeFileSync(
    path.join(winTildeLintWs, 'AGENTS.md'),
    `# Acme App\n\n${maintainMod.buildSteeringDirectivesBlock('okf', STEERING_VERSION, '~/.agents/skills/')}\n`
  );
  assert.ok(
    auditSteeringNotices(winTildeLintWs, STEERING_VERSION, { platform: 'win32' }).some(w => w.includes('~/') && w.includes('Windows')),
    'auditSteeringNotices must flag node ~/ on win32'
  );
  assert.deepStrictEqual(
    auditSteeringNotices(winTildeLintWs, STEERING_VERSION, { platform: 'linux' }),
    [],
    'auditSteeringNotices must allow node ~/.agents/skills/ on linux'
  );

  // === STEP 30: v1.9.5 TRANSITIVE DRIFT GUARD & OKF-LEARN DIAGNOSTICS ===
  console.log('Step 30: Verifying v1.9.5 order-independent transitive Drift Guard and okf-learn diagnostics...');
  const step30Dir = fs.mkdtempSync(path.join(tempDir, 'v195-transitive-'));
  const step30Bundle = path.join(step30Dir, 'docs', 'okf');
  const step30Concepts = path.join(step30Bundle, 'concepts');
  const step30Src = path.join(step30Dir, 'src');
  const step30Subdir = path.join(step30Dir, 'nested', 'subdir');
  fs.mkdirSync(step30Concepts, { recursive: true });
  fs.mkdirSync(step30Src, { recursive: true });
  fs.mkdirSync(step30Subdir, { recursive: true });

  execSync('git init', { cwd: step30Dir, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: step30Dir, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: step30Dir, stdio: 'ignore' });

  const step30CoreFile = path.join(step30Src, 'core.ts');
  fs.writeFileSync(step30CoreFile, 'export const version = 1;\n', 'utf8');
  fs.writeFileSync(
    path.join(step30Bundle, 'index.md'),
    [
      '---',
      'okf_version: "0.2"',
      '---',
      '# Webapp OKF Bundle',
      '',
      '## Concepts and Skills',
      '- [Alpha Consumer](/concepts/alpha-consumer.md) — Alpha consumer.',
      '- [Beta Chain](/concepts/beta-chain.md) — Beta chain.',
      '- [Mixed Consumer](/concepts/mixed-consumer.md) — Mixed consumer.',
      '- [Zeta Provider](/concepts/zeta-provider.md) — Zeta provider.',
      '',
      '## Not yet specified',
      ''
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(path.join(step30Bundle, 'log.md'), '# Change Log\n\nNewest changes recorded chronologically.\n', 'utf8');

  function writeStep30Concepts(tsIso) {
    fs.writeFileSync(
      path.join(step30Concepts, 'zeta-provider.md'),
      [
        '---',
        'type: Subsystem',
        'title: Zeta Provider',
        'description: Core runtime provider.',
        'resource: src/core.ts',
        'generated:',
        '  by: Antigravity/4.0',
        `  at: ${tsIso}`,
        '---',
        '',
        '# Zeta Provider',
        'Provides core runtime primitives.'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(step30Concepts, 'alpha-consumer.md'),
      [
        '---',
        'type: Playbook',
        'title: Alpha Consumer',
        'description: Consumes Zeta Provider.',
        'resource: docs/okf/concepts/zeta-provider.md',
        'generated:',
        '  by: Antigravity/4.0',
        `  at: ${tsIso}`,
        '---',
        '',
        '# Alpha Consumer',
        'Depends on [Zeta Provider](/concepts/zeta-provider.md).'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(step30Concepts, 'beta-chain.md'),
      [
        '---',
        'type: Playbook',
        'title: Beta Chain',
        'description: Second-hop consumer.',
        'resource: docs/okf/concepts/alpha-consumer.md',
        'generated:',
        '  by: Antigravity/4.0',
        `  at: ${tsIso}`,
        '---',
        '',
        '# Beta Chain',
        'Depends on [Alpha Consumer](/concepts/alpha-consumer.md).'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(step30Concepts, 'mixed-consumer.md'),
      [
        '---',
        'type: Subsystem',
        'title: Mixed Consumer',
        'description: Depends on both Zeta Provider and core.ts.',
        'resource: docs/okf/concepts/zeta-provider.md',
        'sources:',
        '  - src/core.ts',
        'generated:',
        '  by: Antigravity/4.0',
        `  at: ${tsIso}`,
        '---',
        '',
        '# Mixed Consumer',
        'References [Zeta Provider](/concepts/zeta-provider.md) and src/core.ts.'
      ].join('\n'),
      'utf8'
    );
  }

  const t0Iso = new Date(Date.now() - 120000).toISOString();
  writeStep30Concepts(t0Iso);
  execSync('git add . && git commit -m "chore: seed transitive concept chain"', {
    cwd: step30Dir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: t0Iso, GIT_COMMITTER_DATE: t0Iso }
  });

  // 30a: Reverse-alphabetical multi-hop transitive sync + mixed code-drift guard + blockedCount telemetry
  fs.writeFileSync(step30CoreFile, 'export const version = 2;\n', 'utf8');
  fs.appendFileSync(path.join(step30Concepts, 'zeta-provider.md'), '\nUpdated runtime note for v2.\n', 'utf8');
  const step30TelPath = path.join(tempDir, 'v195-step30-tel.jsonl');
  const sync30a = JSON.parse(
    execSync(`node "${scripts.maintain}" --json --telemetry "${step30TelPath}"`, { cwd: step30Dir }).toString()
  );
  assert.ok(sync30a.updatedConcepts.includes('concepts/zeta-provider.md'), '30a: edited upstream concept must sync');
  assert.ok(sync30a.updatedConcepts.includes('concepts/alpha-consumer.md'), '30a: reverse-alphabetical 1-hop transitive consumer must sync');
  assert.ok(sync30a.updatedConcepts.includes('concepts/beta-chain.md'), '30a: 2-hop transitive consumer must sync');
  assert.strictEqual(sync30a.skippedUneditedDrift.length, 1, '30a: only mixed-consumer with direct code drift must be blocked');
  assert.strictEqual(sync30a.skippedUneditedDrift[0].file, 'concepts/mixed-consumer.md', '30a: mixed-consumer.md must remain blocked');
  assert.strictEqual(sync30a.skippedUneditedDrift[0].resource, 'core.ts', '30a: mixed-consumer.md must report direct code resource');
  const tel30aRecords = fs.readFileSync(step30TelPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  const lastTel30a = tel30aRecords[tel30aRecords.length - 1];
  assert.strictEqual(lastTel30a.blockedCount, 1, '30a: maintain telemetry must record blockedCount');
  assert.ok(lastTel30a.anomalies.includes('unedited_drift_blocked'), '30a: maintain telemetry must record unedited_drift_blocked');

  // 30b: Blocked upstream must keep downstream concepts blocked
  const t1Iso = new Date(Date.now() - 60000).toISOString();
  writeStep30Concepts(t1Iso);
  execSync('git add . && git commit -m "chore: baseline 30b"', {
    cwd: step30Dir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: t1Iso, GIT_COMMITTER_DATE: t1Iso }
  });
  fs.writeFileSync(step30CoreFile, 'export const version = 3;\n', 'utf8');
  const sync30b = JSON.parse(execSync(`node "${scripts.maintain}" --json`, { cwd: step30Dir }).toString());
  assert.strictEqual(sync30b.updatedConcepts.length, 0, '30b: unedited upstream must block entire transitive chain');
  const blocked30bFiles = sync30b.skippedUneditedDrift.map(d => d.file).sort();
  assert.deepStrictEqual(
    blocked30bFiles,
    ['concepts/alpha-consumer.md', 'concepts/beta-chain.md', 'concepts/mixed-consumer.md', 'concepts/zeta-provider.md'],
    '30b: all 4 concepts must be reported in skippedUneditedDrift when upstream is unedited'
  );

  // 30c: Doc-only upstream edit (no code drift) auto-syncs downstream concepts cleanly
  const t2Iso = new Date(Date.now() - 30000).toISOString();
  writeStep30Concepts(t2Iso);
  execSync('git add . && git commit -m "chore: baseline 30c"', {
    cwd: step30Dir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: t2Iso, GIT_COMMITTER_DATE: t2Iso }
  });
  const zetaPath30c = path.join(step30Concepts, 'zeta-provider.md');
  fs.appendFileSync(zetaPath30c, '\nClarified operational invariants.\n', 'utf8');
  const t2EditDate = new Date(Date.now() - 2000);
  fs.utimesSync(zetaPath30c, t2EditDate, t2EditDate);
  const sync30c = JSON.parse(execSync(`node "${scripts.maintain}" --json`, { cwd: step30Dir }).toString());
  assert.strictEqual(sync30c.skippedUneditedDrift.length, 0, '30c: doc-only upstream edit must sync downstream without blocks');
  assert.ok(sync30c.updatedConcepts.includes('concepts/alpha-consumer.md'), '30c: alpha-consumer.md must sync on doc-only upstream edit');
  assert.ok(sync30c.updatedConcepts.includes('concepts/beta-chain.md'), '30c: beta-chain.md must sync on doc-only upstream edit');
  const lint30c = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: step30Dir }).toString());
  const driftWarnings30c = lint30c.warnings.filter(w => w.includes('Concept drift detected'));
  assert.strictEqual(driftWarnings30c.length, 0, '30c: okf-lint --drift must report 0 concept drift warnings after doc-only sync');

  // 30d: okf-learn ancestor bundle hints, blockedCount propagation, and external search-miss annotation
  const subHints = learnMod.collectWorkspaceConceptHints(step30Subdir);
  assert.ok(subHints && subHints.conceptFilenames.has('zeta-provider.md'), '30d: collectWorkspaceConceptHints must find ancestor bundle concept filenames');
  assert.ok(subHints && subHints.hyphenatedSlugs.has('zeta-provider'), '30d: collectWorkspaceConceptHints must find ancestor bundle hyphenated slugs');

  const extSearchTelPath = path.join(tempDir, 'v195-ext-search-tel.jsonl');
  const extWsDir = path.join(tempDir, 'ext-webapp');
  const extWsNorm = path.resolve(extWsDir).replace(/\\/g, '/');
  fs.writeFileSync(
    extSearchTelPath,
    [
      JSON.stringify({
        timestamp: '2026-12-15T01:00:00Z',
        skill: 'okf-query',
        workspaceRoot: extWsDir,
        mode: 'search',
        query: 'missingWidgetKeyword',
        matchCount: 0,
        anomalies: ['query_miss']
      }),
      JSON.stringify({
        timestamp: '2026-12-15T02:00:00Z',
        skill: 'okf-maintain',
        workspaceRoot: extWsDir,
        mode: 'sync',
        updatedCount: 2,
        blockedCount: 3,
        anomalies: ['unedited_drift_blocked']
      })
    ].join('\n') + '\n',
    'utf8'
  );
  const flatOkfWs = path.join(tempDir, 'flat-okf-ws');
  fs.mkdirSync(path.join(flatOkfWs, 'okf'), { recursive: true });
  const report30d = learnMod.evaluateSkillsPerformance({
    brainDir: path.join(tempDir, 'empty-30d-brain'),
    telemetryPath: extSearchTelPath,
    skillLearningsPath: path.join(tempDir, 'empty-30d-learnings.jsonl'),
    statePath: path.join(tempDir, 'empty-30d-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.strictEqual(report30d.telemetry.driftGuardBlocks[0].blockedCount, 3, '30d: evaluateSkillsPerformance must preserve blockedCount');
  const searchCovRec30d = report30d.recommendations.find(r => r.category === 'search-coverage');
  assert.ok(
    searchCovRec30d && searchCovRec30d.message.includes(`missingWidgetKeyword [in ${extWsNorm}]`),
    '30d: search-coverage recommendation must annotate external workspace misses with [in <workspace>]'
  );
  console.log('✓ v1.9.5 order-independent transitive Drift Guard and okf-learn diagnostics verified.');

  // 31. okf-learn Claude Code PowerShell tool recognition & numbered/elliptical userCorrections filtering
  const psBrainDir = path.join(tempDir, 'ps-claude-brain');
  const psProjectDir = path.join(psBrainDir, 'projects', 'home-jdoe-projects-webapp');
  fs.mkdirSync(psProjectDir, { recursive: true });
  const psSessionId = '00000000-0000-4000-8000-000000000031';
  const psTranscriptPath = path.join(psProjectDir, psSessionId + '.jsonl');
  const psLines = [
    JSON.stringify({
      type: 'user',
      timestamp: '2026-12-16T10:00:00Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: psSessionId,
      message: { role: 'user', content: 'Update the GatewayService timeout and verify OKF.' }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-16T10:00:05Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: psSessionId,
      message: {
        id: 'msg_ps_1',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_ps_1',
            name: 'PowerShell',
            input: {
              command: 'node okf-lint/scripts/lint.js --drift; node okf-query/scripts/query.js --search "GatewayService timeout"'
            }
          }
        ]
      }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-12-16T10:00:08Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: psSessionId,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_ps_1', content: 'OKF CONTEXT BLOCK (1 concept(s) found)' }]
      }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-16T10:00:12Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: psSessionId,
      message: {
        id: 'msg_ps_2',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_ps_2',
            name: 'PowerShell',
            input: {
              command: 'Set-Content -Path docs/okf/concepts/gateway.md -Value "updated"; node okf-maintain/scripts/maintain.js'
            }
          },
          { type: 'text', text: 'Updated `docs/okf/concepts/gateway.md` and ran maintain.' }
        ]
      }
    })
  ];
  fs.writeFileSync(psTranscriptPath, psLines.join('\n') + '\n', 'utf8');
  const psEval = learnMod.evaluateSkillsPerformance({
    conversationId: psSessionId,
    brainDir: psBrainDir,
    telemetryPath: path.join(tempDir, 'ps-empty-tel.jsonl'),
    skillLearningsPath: path.join(tempDir, 'ps-empty-learnings.jsonl'),
    statePath: path.join(tempDir, 'ps-empty-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.equal(psEval.conversation.gateCompliance.sessionStartLint, true, '31: Claude PowerShell tool must satisfy sessionStartLint');
  assert.equal(psEval.conversation.gateCompliance.preWorkQueries, 1, '31: Claude PowerShell tool must count query.js preWorkQueries');
  assert.equal(psEval.conversation.gateCompliance.preCompletionMaintain, true, '31: Claude PowerShell tool must satisfy preCompletionMaintain');
  assert.equal(psEval.conversation.gateCompliance.scorePercent, 100, '31: Claude PowerShell OKF workflow must score 100%');

  assert.equal(
    learnMod.isUserCorrectionTurn('1. Use the standard runner.\n2. Yes, run smoke checks.\n3. No, we use the stock container image.'),
    false,
    '31: isUserCorrectionTurn must ignore numbered list yes/no answers'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn("1. Review the GatewayService flow.\n2. Staging server.\n3. I don't. We can return to this later."),
    false,
    '31: isUserCorrectionTurn must ignore elliptical "I don\'t." answers'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('If the user replies no, skip the upload.'),
    false,
    '31: isUserCorrectionTurn must ignore mid-sentence "no," outside sentence start'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('3. no, that is wrong'),
    true,
    '31: isUserCorrectionTurn must still capture numbered answers containing actual corrections'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn("1. no, don't modify the schema"),
    true,
    '31: isUserCorrectionTurn must still capture numbered corrections with "don\'t"'
  );
  console.log('✓ okf-learn Claude Code PowerShell tool support and numbered/elliptical userCorrections filtering verified.');

  // 32. Descriptive source labels in okf-lint --drift and okf-maintain Drift Guard when sources share basenames
  const srcLabelDir = path.join(tempDir, 'source-label-ws');
  const srcLabelBundle = path.join(srcLabelDir, 'okf');
  const alphaSvcDir = path.join(srcLabelDir, 'services', 'alpha');
  const betaSvcDir = path.join(srcLabelDir, 'services', 'beta');
  fs.mkdirSync(srcLabelBundle, { recursive: true });
  fs.mkdirSync(alphaSvcDir, { recursive: true });
  fs.mkdirSync(betaSvcDir, { recursive: true });
  fs.writeFileSync(path.join(alphaSvcDir, 'index.js'), 'export const alpha = 1;\n', 'utf8');
  fs.writeFileSync(path.join(betaSvcDir, 'index.js'), 'export const beta = 1;\n', 'utf8');
  fs.writeFileSync(path.join(srcLabelBundle, 'index.md'), '---\nokf_version: 0.2\n---\n\n# Index\n- [Gateway Map](gateway-map.md)\n\n## Not yet specified\n', 'utf8');
  fs.writeFileSync(path.join(srcLabelBundle, 'log.md'), '# Change Log\n', 'utf8');
  const baseTime32 = '2026-12-10T12:00:00Z';
  fs.writeFileSync(
    path.join(srcLabelBundle, 'gateway-map.md'),
    `---\ntype: Concept\ntitle: Gateway Map\ndescription: Maps alpha and beta service entrypoints.\nstatus: stable\ngenerated:\n  by: Test\n  at: ${baseTime32}\nsources:\n  - services/alpha/index.js\n  - services/beta/index.js\n---\n\n# Overview\nDocuments alpha and beta entrypoints.\n`,
    'utf8'
  );
  execSync('git init -b main && git config user.email "test@example.com" && git config user.name "Test" && git add . && git commit -m "init"', {
    cwd: srcLabelDir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: baseTime32, GIT_COMMITTER_DATE: baseTime32 }
  });
  const laterTime32 = '2026-12-11T12:00:00Z';
  fs.writeFileSync(path.join(betaSvcDir, 'index.js'), 'export const beta = 2; // updated\n', 'utf8');
  execSync('git add services/beta/index.js && git commit -m "update beta"', {
    cwd: srcLabelDir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: laterTime32, GIT_COMMITTER_DATE: laterTime32 }
  });

  const lint32Out = execSync(`node "${scripts.lint}" --drift`, { cwd: srcLabelDir }).toString();
  assert.ok(
    lint32Out.includes("Source 'services/beta/index.js'"),
    `32: okf-lint --drift must display exact source path rather than numeric index, got:\n${lint32Out}`
  );
  assert.ok(
    !lint32Out.includes('Source resource [1]'),
    '32: okf-lint --drift must not fall back to opaque Source resource [1]'
  );
  const maintain32Out = execSync(`node "${scripts.maintain}"`, { cwd: srcLabelDir }).toString();
  assert.ok(
    maintain32Out.includes('services/beta/index.js'),
    `32: okf-maintain Drift Guard must report disambiguated relative path services/beta/index.js, got:\n${maintain32Out}`
  );
  console.log('✓ okf-lint and okf-maintain descriptive source drift labels verified.');

  console.log('✓ okf-learn session audit, learning signals extraction, and --bind auto-remediation verified.');
  console.log('✓ Concept verification (--verify, --stale-after, --all-stale, --clear-stale) and consolidated --prune/--upgrade verified.');
  console.log('✓ Skill self-improvement telemetry, pre-completion nudge, and --evaluate transcript analyzer verified.');
  console.log('✓ okf-query primary ranking, basename fallback, search output budgeting, and batched git log verified.');
  console.log('✓ Windows ~/ steering fix, static media frontier exclusion, smart comma resource split, and unindexed concept auto-indexing verified.');

  } finally {
    cleanupDir(tempDir);
  }
});
