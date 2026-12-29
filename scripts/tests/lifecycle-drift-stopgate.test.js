'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { REPO_ROOT, SCRIPTS, STEERING_VERSION, createTempDir, cleanupDir } = require('./helpers.js');

test('OKF drift fast-path, head-tree invalidation, Stop Gate feedback, and userCorrections heuristics', () => {
  const tempDir = createTempDir('okf-drift-stopgate-');
  const scripts = SCRIPTS;
  const maintainMod = require(scripts.maintain);
  const learnMod = require(scripts.learn);
  const flatOkfWs = path.join(tempDir, 'flat-okf-ws');
  fs.mkdirSync(path.join(flatOkfWs, 'okf'), { recursive: true });
  fs.writeFileSync(path.join(flatOkfWs, 'okf', 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n', 'utf8');

  try {

  // hasConceptSemanticEdit fast-path with useCachedDirtySet: true
  const cleanFastRepo = path.join(tempDir, 'clean-drift-fastpath-repo');
  fs.mkdirSync(path.join(cleanFastRepo, 'docs', 'okf', 'concepts'), { recursive: true });
  fs.mkdirSync(path.join(cleanFastRepo, 'src'), { recursive: true });
  execSync('git init', { cwd: cleanFastRepo, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: cleanFastRepo, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: cleanFastRepo, stdio: 'ignore' });
  const cleanConceptPath = path.join(cleanFastRepo, 'docs', 'okf', 'concepts', 'gateway.md');
  fs.writeFileSync(path.join(cleanFastRepo, 'src', 'gateway.js'), 'export const retry = 1;\n', 'utf8');
  fs.writeFileSync(
    cleanConceptPath,
    '---\ntype: Module\ntitle: GatewayService\ndescription: Gateway module\nresource: src/gateway.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-12-01T00:00:00Z\n---\n\n# Overview\nGateway module.\n',
    'utf8'
  );
  execSync('git add .', { cwd: cleanFastRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: init gateway repo"', { cwd: cleanFastRepo, stdio: 'ignore' });
  assert.equal(
    maintainMod.hasConceptSemanticEdit(cleanConceptPath, cleanFastRepo, { useCachedDirtySet: true }),
    false,
    'hasConceptSemanticEdit fast-path must return false for clean tracked concept in git'
  );

  const dirtyFastRepo = path.join(tempDir, 'dirty-drift-fastpath-repo');
  fs.mkdirSync(path.join(dirtyFastRepo, 'docs', 'okf', 'concepts'), { recursive: true });
  fs.mkdirSync(path.join(dirtyFastRepo, 'src'), { recursive: true });
  execSync('git init', { cwd: dirtyFastRepo, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: dirtyFastRepo, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: dirtyFastRepo, stdio: 'ignore' });
  const dirtyConceptPath = path.join(dirtyFastRepo, 'docs', 'okf', 'concepts', 'gateway.md');
  fs.writeFileSync(path.join(dirtyFastRepo, 'src', 'gateway.js'), 'export const retry = 1;\n', 'utf8');
  fs.writeFileSync(
    dirtyConceptPath,
    '---\ntype: Module\ntitle: GatewayService\ndescription: Gateway module\nresource: src/gateway.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-12-01T00:00:00Z\n---\n\n# Overview\nGateway module.\n',
    'utf8'
  );
  execSync('git add .', { cwd: dirtyFastRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: init dirty gateway repo"', { cwd: dirtyFastRepo, stdio: 'ignore' });
  fs.appendFileSync(dirtyConceptPath, '\nAdded exponential backoff.\n', 'utf8');
  assert.equal(
    maintainMod.hasConceptSemanticEdit(dirtyConceptPath, dirtyFastRepo, { useCachedDirtySet: true }),
    true,
    'hasConceptSemanticEdit fast-path must return true when tracked concept has semantic prose edits'
  );
  const untrackedConceptPath = path.join(dirtyFastRepo, 'docs', 'okf', 'concepts', 'new-service.md');
  fs.writeFileSync(
    untrackedConceptPath,
    '---\ntype: Module\ntitle: NewService\ndescription: New service\nresource: src/gateway.js\n---\n\n# Overview\nNew.\n',
    'utf8'
  );
  assert.equal(
    maintainMod.hasConceptSemanticEdit(untrackedConceptPath, dirtyFastRepo, { useCachedDirtySet: true }),
    true,
    'hasConceptSemanticEdit fast-path must return true for newly created untracked concept files'
  );

  // Subprocess-avoidance & HEAD-tree exactness test via injectable execFileSync spy in createGitDrift
  const { execFileSync: nodeExecFileSync } = require('child_process');
  const { createGitDrift } = require(path.resolve(__dirname, '../../okf-maintain/scripts/lib/git-drift.js'));
  const spyDriftRepo = path.join(tempDir, 'spy-drift-head-tree-repo');
  fs.mkdirSync(path.join(spyDriftRepo, 'docs', 'okf', 'concepts'), { recursive: true });
  fs.mkdirSync(path.join(spyDriftRepo, 'src'), { recursive: true });
  execSync('git init', { cwd: spyDriftRepo, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: spyDriftRepo, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: spyDriftRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(spyDriftRepo, 'src', 'gateway.js'), 'export const retry = 1;\n', 'utf8');
  const spyConceptNames = ['gateway.md', 'billing.md', 'auth.md'];
  const spyConceptPaths = spyConceptNames.map(name => {
    const p = path.join(spyDriftRepo, 'docs', 'okf', 'concepts', name);
    fs.writeFileSync(
      p,
      `---\ntype: Module\ntitle: ${name}\ndescription: Module ${name}\nresource: src/gateway.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-12-01T00:00:00Z\n---\n\n# Overview\n${name}\n`,
      'utf8'
    );
    return p;
  });
  const removedConceptPath = path.join(spyDriftRepo, 'docs', 'okf', 'concepts', 'removed.md');
  fs.writeFileSync(
    removedConceptPath,
    '---\ntype: Module\ntitle: RemovedService\ndescription: Removed module\nresource: src/gateway.js\n---\n\n# Overview\nRemoved.\n',
    'utf8'
  );
  execSync('git add .', { cwd: spyDriftRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: init concepts including removed"', { cwd: spyDriftRepo, stdio: 'ignore' });
  execSync('git rm docs/okf/concepts/removed.md', { cwd: spyDriftRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(spyDriftRepo, '.gitignore'), 'docs/okf/concepts/removed.md\n', 'utf8');
  execSync('git add .gitignore', { cwd: spyDriftRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: remove and ignore removed concept"', { cwd: spyDriftRepo, stdio: 'ignore' });
  fs.writeFileSync(
    removedConceptPath,
    '---\ntype: Module\ntitle: RemovedService\ndescription: Recreated ignored module\nresource: src/gateway.js\n---\n\n# Overview\nRecreated.\n',
    'utf8'
  );

  const cleanGitCalls = [];
  const cleanSpyExec = (cmd, args, opts) => {
    if (cmd === 'git') cleanGitCalls.push(args);
    return nodeExecFileSync(cmd, args, opts);
  };
  const cleanSpyDrift = createGitDrift({
    parseFrontmatter: maintainMod.parseFrontmatter,
    isReservedBundleFile: () => false,
    execFileSync: cleanSpyExec
  });
  for (const cp of spyConceptPaths) {
    assert.equal(
      cleanSpyDrift.hasConceptSemanticEdit(cp, spyDriftRepo, { useCachedDirtySet: true }),
      false,
      `Clean HEAD-tracked concept ${path.basename(cp)} must return false`
    );
  }
  assert.equal(
    cleanGitCalls.filter(a => a.includes('show')).length,
    0,
    'hasConceptSemanticEdit fast-path must spawn 0 git show processes across clean HEAD-tracked concepts'
  );
  assert.equal(
    cleanGitCalls.filter(a => a.includes('ls-tree')).length,
    1,
    'hasConceptSemanticEdit fast-path must batch HEAD tree lookup into 1 git ls-tree call'
  );
  assert.equal(
    cleanSpyDrift.hasConceptSemanticEdit(removedConceptPath, spyDriftRepo, { useCachedDirtySet: true }),
    true,
    'Deleted-then-gitignored concept absent from HEAD must not hit clean fast-path and must return true'
  );

  const dirtyGitCalls = [];
  const dirtySpyExec = (cmd, args, opts) => {
    if (cmd === 'git') dirtyGitCalls.push(args);
    return nodeExecFileSync(cmd, args, opts);
  };
  const dirtySpyDrift = createGitDrift({
    parseFrontmatter: maintainMod.parseFrontmatter,
    isReservedBundleFile: () => false,
    execFileSync: dirtySpyExec
  });
  assert.equal(
    dirtySpyDrift.hasConceptSemanticEdit(dirtyConceptPath, dirtyFastRepo, { useCachedDirtySet: true }),
    true,
    'Dirty concept must fall through fast-path and return true'
  );
  assert.equal(
    dirtyGitCalls.filter(a => a.includes('show')).length,
    1,
    'Dirty concept must invoke git show exactly once'
  );

  // okf-learn passive telemetry driftGuardBlocks surfacing & threshold (>= 3)
  const driftTelPath = path.join(tempDir, 'drift-guard-tel.jsonl');
  const twoBlockEvents = [
    {
      timestamp: '2026-12-08T01:00:00Z',
      skill: 'okf-maintain',
      workspaceRoot: '/home/jdoe/projects/webapp',
      mode: 'sync',
      updatedCount: 0,
      anomalies: ['unedited_drift_blocked']
    },
    {
      timestamp: '2026-12-08T02:00:00Z',
      skill: 'okf-maintain',
      workspaceRoot: '/home/jdoe/projects/webapp',
      mode: 'sync',
      updatedCount: 1,
      anomalies: ['unedited_drift_blocked']
    }
  ];
  fs.writeFileSync(driftTelPath, twoBlockEvents.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  const twoBlocksReport = learnMod.evaluateSkillsPerformance({
    brainDir: path.join(tempDir, 'empty-drift-brain'),
    telemetryPath: driftTelPath,
    skillLearningsPath: path.join(tempDir, 'drift-empty-learnings.jsonl'),
    statePath: path.join(tempDir, 'drift-empty-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.equal(twoBlocksReport.telemetry.driftGuardBlocks.length, 2, 'telemetry.driftGuardBlocks must record 2 unedited_drift_blocked events');
  assert.equal(
    twoBlocksReport.recommendations.some(r => r.category === 'drift-guard'),
    false,
    'drift-guard recommendation must not fire below threshold of 3 blocks'
  );
  fs.appendFileSync(
    driftTelPath,
    JSON.stringify({
      timestamp: '2026-12-08T03:00:00Z',
      skill: 'okf-maintain',
      workspaceRoot: '/home/jdoe/projects/webapp',
      mode: 'sync',
      updatedCount: 0,
      anomalies: ['unedited_drift_blocked']
    }) + '\n',
    'utf8'
  );
  const threeBlocksReport = learnMod.evaluateSkillsPerformance({
    brainDir: path.join(tempDir, 'empty-drift-brain'),
    telemetryPath: driftTelPath,
    skillLearningsPath: path.join(tempDir, 'drift-empty-learnings.jsonl'),
    statePath: path.join(tempDir, 'drift-empty-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.equal(threeBlocksReport.telemetry.driftGuardBlocks.length, 3, 'telemetry.driftGuardBlocks must record 3 unedited_drift_blocked events');
  assert.ok(
    threeBlocksReport.recommendations.some(r => r.category === 'drift-guard' && r.priority === 'MED'),
    'learn.js must emit a MED drift-guard recommendation when >= 3 unedited_drift_blocked events are recorded'
  );

  // canonicalPath memoization & resetGitCaches() invalidation
  const okfCore = require(path.resolve(__dirname, '../../scripts/lib/okf-core.js'));
  const canonicalMemoTarget = path.join(tempDir, 'canonical-memo-target');
  fs.mkdirSync(canonicalMemoTarget, { recursive: true });
  okfCore.resetGitCaches();
  const hasNativeRealpath = typeof fs.realpathSync.native === 'function';
  const origRealpathFn = hasNativeRealpath ? fs.realpathSync.native : fs.realpathSync;
  let realpathSpyCalls = 0;
  const spyRealpathFn = function (...fnArgs) {
    realpathSpyCalls++;
    return origRealpathFn.apply(this, fnArgs);
  };
  if (hasNativeRealpath) fs.realpathSync.native = spyRealpathFn;
  else fs.realpathSync = spyRealpathFn;
  try {
    for (let k = 0; k < 5; k++) {
      okfCore.canonicalPath(canonicalMemoTarget);
    }
    assert.equal(
      realpathSpyCalls,
      1,
      'canonicalPath must memoize repeated resolutions to 1 realpathSync syscall across 5 calls'
    );
    okfCore.resetGitCaches();
    okfCore.canonicalPath(canonicalMemoTarget);
    assert.equal(
      realpathSpyCalls,
      2,
      'resetGitCaches() must clear canonicalPathCache so subsequent canonicalPath re-resolves'
    );
  } finally {
    if (hasNativeRealpath) fs.realpathSync.native = origRealpathFn;
    else fs.realpathSync = origRealpathFn;
  }

  // getRepoHeadTreeSet invalidation on resetGitCaches() and HEAD SHA advancement
  const headInvalidationRepo = path.join(tempDir, 'head-tree-invalidation-repo');
  fs.mkdirSync(path.join(headInvalidationRepo, 'docs', 'okf', 'concepts'), { recursive: true });
  fs.mkdirSync(path.join(headInvalidationRepo, 'src'), { recursive: true });
  execSync('git init', { cwd: headInvalidationRepo, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: headInvalidationRepo, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: headInvalidationRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(headInvalidationRepo, 'src', 'app.js'), 'export const v = 1;\n', 'utf8');
  const alphaConceptPath = path.join(headInvalidationRepo, 'docs', 'okf', 'concepts', 'alpha.md');
  fs.writeFileSync(
    alphaConceptPath,
    '---\ntype: Module\ntitle: AlphaService\ndescription: Alpha\nresource: src/app.js\n---\n\n# Overview\nAlpha.\n',
    'utf8'
  );
  execSync('git add .', { cwd: headInvalidationRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: commit alpha"', { cwd: headInvalidationRepo, stdio: 'ignore' });

  const invGitCalls = [];
  const invSpyDrift = createGitDrift({
    parseFrontmatter: maintainMod.parseFrontmatter,
    isReservedBundleFile: () => false,
    execFileSync: (cmd, args, opts) => {
      if (cmd === 'git') invGitCalls.push(args);
      return nodeExecFileSync(cmd, args, opts);
    }
  });
  assert.equal(
    invSpyDrift.hasConceptSemanticEdit(alphaConceptPath, headInvalidationRepo, { useCachedDirtySet: true }),
    false,
    'Clean HEAD-tracked alpha.md must return false on initial check'
  );
  assert.equal(invGitCalls.filter(a => a.includes('ls-tree')).length, 1);
  assert.equal(invGitCalls.filter(a => a.includes('show')).length, 0);

  const betaConceptPath = path.join(headInvalidationRepo, 'docs', 'okf', 'concepts', 'beta.md');
  fs.writeFileSync(
    betaConceptPath,
    '---\ntype: Module\ntitle: BetaService\ndescription: Beta\nresource: src/app.js\n---\n\n# Overview\nBeta.\n',
    'utf8'
  );
  execSync('git add .', { cwd: headInvalidationRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: commit beta"', { cwd: headInvalidationRepo, stdio: 'ignore' });
  invSpyDrift.resetGitCaches();
  assert.equal(
    invSpyDrift.hasConceptSemanticEdit(betaConceptPath, headInvalidationRepo, { useCachedDirtySet: true }),
    false,
    'After resetGitCaches(), newly committed beta.md must be recognized in HEAD without spawning git show'
  );
  assert.equal(invGitCalls.filter(a => a.includes('ls-tree')).length, 2);
  assert.equal(invGitCalls.filter(a => a.includes('show')).length, 0);

  const gammaConceptPath = path.join(headInvalidationRepo, 'docs', 'okf', 'concepts', 'gamma.md');
  fs.writeFileSync(
    gammaConceptPath,
    '---\ntype: Module\ntitle: GammaService\ndescription: Gamma\nresource: src/app.js\n---\n\n# Overview\nGamma.\n',
    'utf8'
  );
  execSync('git add .', { cwd: headInvalidationRepo, stdio: 'ignore' });
  execSync('git commit -m "chore: commit gamma"', { cwd: headInvalidationRepo, stdio: 'ignore' });
  invSpyDrift.getRepoCommitTimeMap(headInvalidationRepo, true);
  const refreshedHeadSet = invSpyDrift.getRepoHeadTreeSet(headInvalidationRepo);
  const canonicalGammaPath = (typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(gammaConceptPath)
    : fs.realpathSync(gammaConceptPath)).toLowerCase();
  assert.ok(
    refreshedHeadSet && refreshedHeadSet.has(canonicalGammaPath),
    'HEAD SHA advancement must automatically invalidate cached getRepoHeadTreeSet'
  );
  assert.equal(invGitCalls.filter(a => a.includes('ls-tree')).length, 3);

  // Step 33: Verify steering v1.10.0 ops wording, omission userCorrections, and manual /okf-maintain rescue detection
  assert.equal(STEERING_VERSION, '1.10.0', 'STEERING_VERSION must be bumped to 1.10.0');
  const renderedSteering = maintainMod.buildSteeringDirectivesBlock('docs/okf', STEERING_VERSION, '');
  assert.ok(
    renderedSteering.includes('live troubleshooting/device/server operations') &&
      renderedSteering.includes('0 local repo files were edited'),
    'Steering v1.10.0 must cover live troubleshooting/device/server ops even with 0 local edits'
  );

  const learnMod33 = require(scripts.learn);
  assert.equal(
    learnMod33.isUserCorrectionTurn('Why was the bundle not maintained automatically and I had to explicitly call okf-maintain?'),
    true,
    'isUserCorrectionTurn must detect manual-intervention complaints'
  );
  assert.equal(
    learnMod33.isUserCorrectionTurn("Why didn't you update the gateway concept before reporting complete?"),
    true,
    'isUserCorrectionTurn must detect omission complaints ("why didn\'t you")'
  );
  assert.equal(
    learnMod33.isUserCorrectionTurn('Why is the response cache not enabled in local dev?'),
    false,
    'isUserCorrectionTurn must ignore present-tense factual "why is ... not" questions'
  );

  const manualRescuePath = path.join(tempDir, '00000000-0000-4000-8000-000000000033.jsonl');
  fs.writeFileSync(
    manualRescuePath,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T10:00:00Z', message: { content: 'Investigate gateway logs on staging' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T10:00:05Z',
        message: {
          id: 'msg_1',
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'node okf-lint/scripts/lint.js --drift' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'node okf-query/scripts/query.js --search gateway' } },
            { type: 'text', text: 'OKF Check: docs/okf/concepts/gateway.md. Found the timeout issue.' }
          ]
        }
      }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T10:01:00Z', message: { content: '<command-message>okf-maintain</command-message>\n<command-name>/okf-maintain</command-name>' } }),
      JSON.stringify({ type: 'user', isMeta: true, timestamp: '2026-12-24T10:01:00Z', message: { content: 'Base directory for this skill: /home/jdoe/.claude/skills/okf-maintain' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T10:01:05Z',
        message: {
          id: 'msg_2',
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node okf-maintain/scripts/maintain.js' } }]
        }
      }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T10:02:00Z', message: { content: 'Why was the bundle not maintained automatically and I had to explicitly call okf-maintain?' } })
    ].join('\n') + '\n',
    'utf8'
  );
  const rescueEval = learnMod33.analyzeSingleTranscript(manualRescuePath, '00000000-0000-4000-8000-000000000033');
  assert.equal(rescueEval.conversation.gateCompliance.manualMaintainInvoked, true, 'Manual /okf-maintain after prior work must set manualMaintainInvoked');
  assert.equal(rescueEval.conversation.gateCompliance.preCompletionMaintain, false, 'Manual user rescue must not pass preCompletionMaintain');
  assert.equal(rescueEval.conversation.gateCompliance.scorePercent, 75, 'Manual rescue session with other gates passed must score 75%');
  assert.equal(rescueEval.userCorrections.length, 1, 'Manual-intervention turn must be recorded in userCorrections');

  const turn1MaintainPath = path.join(tempDir, '00000000-0000-4000-8000-000000000034.jsonl');
  fs.writeFileSync(
    turn1MaintainPath,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T11:00:00Z', message: { content: '<command-message>okf-maintain</command-message>\n<command-name>/okf-maintain</command-name>' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T11:00:05Z',
        message: {
          id: 'msg_10',
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'node okf-query/scripts/query.js --search gateway' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'node okf-lint/scripts/lint.js --drift' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'node okf-maintain/scripts/maintain.js' } },
            { type: 'text', text: 'OKF Check: docs/okf/concepts/gateway.md. Bundle maintained.' }
          ]
        }
      })
    ].join('\n') + '\n',
    'utf8'
  );
  const turn1Eval = learnMod33.analyzeSingleTranscript(turn1MaintainPath, '00000000-0000-4000-8000-000000000034');
  assert.equal(turn1Eval.conversation.gateCompliance.manualMaintainInvoked, false, 'Turn-1 dedicated /okf-maintain session must not flag manualMaintainInvoked');
  assert.equal(turn1Eval.conversation.gateCompliance.preCompletionMaintain, true, 'Turn-1 dedicated /okf-maintain session must satisfy preCompletionMaintain');
  assert.equal(turn1Eval.conversation.gateCompliance.scorePercent, 100);

  const transcriptHelpers = require(path.join(REPO_ROOT, 'okf-learn', 'scripts', 'lib', 'transcript-helpers.js'));
  assert.equal(
    transcriptHelpers.isSyntheticUserTurn('Stop hook feedback:\n[OKF Stop Gate] This turn ran operational/troubleshooting shell commands.'),
    true,
    'isSyntheticUserTurn must filter Stop hook feedback messages'
  );
  const stopFeedbackLearnPath = path.join(tempDir, '00000000-0000-4000-8000-000000000035.jsonl');
  fs.writeFileSync(
    stopFeedbackLearnPath,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T12:00:00Z', message: { content: 'Inspect the gateway service status' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T12:00:05Z',
        message: { id: 'msg_20', content: [{ type: 'text', text: 'Gateway service is healthy.' }] }
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-24T12:00:06Z',
        message: { content: 'Stop hook feedback:\n[OKF Stop Gate] Do not stop yet; you should be checking the bundle instead.' }
      })
    ].join('\n') + '\n',
    'utf8'
  );
  const stopFeedbackEval = learnMod33.analyzeSingleTranscript(stopFeedbackLearnPath, '00000000-0000-4000-8000-000000000035');
  assert.equal(stopFeedbackEval.conversation.userTurnCount, 1, 'Stop hook feedback without isMeta must not inflate userTurnCount');
  assert.equal(stopFeedbackEval.userCorrections.length, 0, 'Stop hook feedback without isMeta must not trigger userCorrections');

  // Claude Code local UI commands (/add-dir, <local-command-caveat>, <local-command-stdout>) must not inflate userTurnCount
  const localCmdPath = path.join(tempDir, '00000000-0000-4000-8000-000000000036.jsonl');
  fs.writeFileSync(
    localCmdPath,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:00Z', isMeta: true, message: { content: '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>' } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:01Z', message: { content: '<command-name>/add-dir</command-name>\n<command-message>add-dir</command-message>\n<command-args>/workspace/GatewayService</command-args>' } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:02Z', message: { content: '<local-command-stdout>Added /workspace/GatewayService</local-command-stdout>' } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:03Z', isMeta: true, message: { content: '<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>' } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:04Z', message: { content: '<command-name>/custom-local</command-name>\n<command-message>custom-local</command-message>' } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:05Z', message: { content: '<command-name>/okf</command-name>\n<command-message>okf</command-message>' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-24T13:00:10Z', message: { id: 'msg_30', content: [{ type: 'text', text: 'Bundle initialized in `GatewayService/okf`.' }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-24T13:00:15Z', message: { content: 'Inspect the gateway service configuration.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-24T13:00:20Z', message: { id: 'msg_31', content: [{ type: 'text', text: 'All good.' }] } })
    ].join('\n') + '\n',
    'utf8'
  );
  const localCmdEval = learnMod33.analyzeSingleTranscript(localCmdPath, '00000000-0000-4000-8000-000000000036');
  assert.equal(localCmdEval.conversation.userTurnCount, 2, 'Local UI commands must not inflate userTurnCount');
  assert.ok(localCmdEval.conversation.gateCompliance.conceptCitations > 0, 'Path-prefixed `GatewayService/okf` citation must count');

  // isMetaLearnTranscript must treat /add-dir + /okf-learn as a meta /okf-learn session
  const transcriptDiscovery = require(path.join(REPO_ROOT, 'okf-learn', 'scripts', 'lib', 'transcript-discovery.js'));
  const metaWithAddDirLines = [
    JSON.stringify({ type: 'user', timestamp: '2026-12-24T14:00:00Z', message: { content: '<command-name>/add-dir</command-name>\n<command-args>/workspace/webapp</command-args>' } }),
    JSON.stringify({ type: 'user', timestamp: '2026-12-24T14:00:01Z', message: { content: '<local-command-stdout>Added /workspace/webapp</local-command-stdout>' } }),
    JSON.stringify({ type: 'user', timestamp: '2026-12-24T14:00:02Z', message: { content: '<command-name>/okf-learn</command-name>\n<command-message>okf-learn</command-message>' } })
  ];
  assert.equal(transcriptDiscovery.isMetaLearnTranscript(metaWithAddDirLines), true, 'isMetaLearnTranscript must ignore /add-dir local commands');

  // hasConceptCitation must accept path-prefixed okf bundle dirs without trailing slash, and reject bare `okf`
  assert.equal(transcriptHelpers.hasConceptCitation('Updated `GatewayService/okf` findings.'), true, 'Path-prefixed `GatewayService/okf` must match');
  assert.equal(transcriptHelpers.hasConceptCitation('Checked `docs/okf` bundle.'), true, 'Path-prefixed `docs/okf` must match');
  assert.equal(transcriptHelpers.hasConceptCitation('Discussed `okf` in general.'), false, 'Bare `okf` must not match as a concept citation');

  // Stop Gate feedback blocks (both isMeta and non-isMeta) must be captured in friction.stopGateBlocks
  // without inflating userTurnCount or userCorrections, and surfaced in recommendations & recentSessions
  const sgBrainDir = path.join(tempDir, 'stop-gate-brain');
  const sgConvId = '00000000-0000-4000-8000-000000000037';
  const sgLogDir = path.join(sgBrainDir, sgConvId);
  fs.mkdirSync(sgLogDir, { recursive: true });
  const sgTranscriptPath = path.join(sgLogDir, `${sgConvId}.jsonl`);
  fs.writeFileSync(
    sgTranscriptPath,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-29T10:00:00Z', cwd: '/workspace/webapp', message: { content: 'Update the gateway docs and commit.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-29T10:00:05Z', message: { id: 'sg_1', content: [{ type: 'text', text: 'Committed docs/okf/concepts/gateway.md.' }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-29T10:00:06Z', isMeta: true, message: { content: 'Stop hook feedback:\n[OKF Stop Gate] Drift/lint issues remain (0 error(s), 2 warning(s)). Update affected OKF concept(s) and run okf-maintain before finishing.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-29T10:00:10Z', message: { id: 'sg_2', content: [{ type: 'text', text: 'Fixed warnings.' }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-29T10:00:15Z', message: { content: 'Stop hook feedback:\n[OKF Stop Gate] This turn ran operational/troubleshooting shell commands without updating the OKF bundle.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-29T10:00:20Z', message: { id: 'sg_3', content: [{ type: 'text', text: 'Confirmed no durable knowledge was produced.' }] } })
    ].join('\n') + '\n',
    'utf8'
  );
  const sgEval = learnMod33.analyzeSingleTranscript(sgTranscriptPath, sgConvId);
  assert.equal(sgEval.conversation.friction.stopGateBlocks.length, 2, 'Both isMeta and non-isMeta Stop Gate feedback records must be captured');
  assert.equal(sgEval.conversation.friction.stopGateBlocks[0].kind, 'lint-drift');
  assert.equal(sgEval.conversation.friction.stopGateBlocks[1].kind, 'unmaintained-ops');
  assert.equal(sgEval.conversation.userTurnCount, 1, 'Stop Gate feedback must not inflate userTurnCount');
  assert.equal(sgEval.userCorrections.length, 0, 'Stop Gate feedback must not trigger userCorrections');

  const sgReport = learnMod33.evaluateSkillsPerformance({
    conversationId: sgTranscriptPath,
    brainDir: sgBrainDir,
    recentLimit: 5,
    telemetryPath: path.join(tempDir, 'sg-empty-tel.jsonl'),
    skillLearningsPath: path.join(tempDir, 'sg-empty-notes.jsonl'),
    statePath: path.join(tempDir, 'sg-state.json'),
    workspaceRoot: tempDir,
    bundleRoot: path.join(tempDir, 'docs', 'okf')
  });
  const sgRec = sgReport.recommendations.find(r => r.category === 'stop-gate');
  assert.ok(sgRec && sgRec.priority === 'MED', 'learn.js must emit a MED stop-gate recommendation when stopGateBlocks is non-empty');
  assert.ok(sgRec.message.includes('1 lint-drift') && sgRec.message.includes('1 unmaintained-ops'));
  assert.ok(!sgReport.recommendations.some(r => r.category === 'healthy'), 'Session with Stop Gate blocks must not be reported as healthy');
  const sgCliReport = learnMod33.evaluateSkillsPerformance({
    brainDir: sgBrainDir,
    recentLimit: 5,
    telemetryPath: path.join(tempDir, 'sg-empty-tel.jsonl'),
    skillLearningsPath: path.join(tempDir, 'sg-empty-notes.jsonl'),
    statePath: path.join(tempDir, 'sg-state.json'),
    workspaceRoot: tempDir,
    bundleRoot: path.join(tempDir, 'docs', 'okf')
  });
  if (sgCliReport.recentSessions.length > 0) {
    assert.equal(sgCliReport.recentSessions[0].stopGateBlocks, 2);
    assert.equal(sgCliReport.recentSessions[0].userCorrections, 0);
  }

  // Forwarded bug reports and product-domain "wrong" descriptions must not trigger userCorrections,
  // while agent-directed "wrong" corrections still must.
  assert.equal(
    transcriptHelpers.isUserCorrectionTurn(
      'I received the following message:\nCustomer reports the badge reader is sending wrong info or routing to the wrong zone.'
    ),
    false,
    'Forwarded external message with product "wrong" must not trigger userCorrections'
  );
  assert.equal(
    transcriptHelpers.isUserCorrectionTurn(
      'Check if the gateway is displaying the wrong status code for expired tokens.'
    ),
    false,
    'Product-domain "wrong" bug description must not trigger userCorrections'
  );
  assert.equal(
    transcriptHelpers.isUserCorrectionTurn('You picked the wrong concept for the auth middleware.'),
    true,
    'Agent-directed "wrong concept" must still trigger userCorrections'
  );

  } finally {
    cleanupDir(tempDir);
  }
});
