'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const coreMod = require('../lib/okf-core.js');
const learnMod = require('../../okf-learn/scripts/learn.js');
const evalMod = require('../eval-okf.js');
const {
  loadJudgments,
  recordJudgment,
  buildStratifiedJudgeQueue,
  runExternalJudge
} = require('../../okf-learn/scripts/lib/judge-pipeline.js');
const {
  createInitialState,
  evaluateConvergenceStatus,
  selectNextHypothesis,
  evaluateCandidateVerdict,
  evaluateCanaryHealth,
  buildAntigravityDispatchPayload
} = require('../../okf-learn/scripts/lib/convergence-engine.js');
const {
  indexCorpus,
  computeCohortReport,
  bootstrapMeanCI,
  mannWhitneyU,
  assignDatasetSplits,
  loadTelemetryArchive
} = require('../../okf-learn/scripts/lib/corpus-warehouse.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function makeAntigravityTranscript({ convId, wsPath, usedOkf = true, withRework = false, withCorrection = false, tsBase = '2026-12-01T10:00:00.000Z' }) {
  const baseMs = new Date(tsBase).getTime();
  const t = (sec) => new Date(baseMs + sec * 1000).toISOString();
  const steps = [
    { step_index: 1, type: 'USER_INPUT', created_at: t(0), content: '<USER_REQUEST>Update auth token expiry handling</USER_REQUEST>' },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: t(10),
      content: usedOkf ? 'Checking docs/okf/concepts/auth-service.md first.' : 'Reading source files.',
      tool_calls: usedOkf
        ? [
            { name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift' } },
            { name: 'run_command', args: { CommandLine: 'node okf-query/scripts/query.js --file src/auth/token-service.js' } }
          ]
        : [
            { name: 'read_file', args: { Path: `${wsPath}/src/a.js` } },
            { name: 'read_file', args: { Path: `${wsPath}/src/b.js` } },
            { name: 'read_file', args: { Path: `${wsPath}/src/c.js` } }
          ]
    },
    {
      step_index: 3,
      type: 'TOOL_RESULT',
      created_at: t(15),
      content: usedOkf
        ? '=== OKF CONTEXT BLOCK (1 concept(s) found) ===\n\n[Concept: Auth Service]\nFile:        concepts/auth-service.md\nType:        Subsystem\n========================================\n'
        : 'Showing lines 1-10 of 10\n// file contents'
    },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      created_at: t(25),
      content: usedOkf ? 'Based on auth-service.md, updating token-service.js.' : 'Editing token-service.js now.',
      tool_calls: [
        { name: 'edit_file', args: { Path: `${wsPath}/src/auth/token-service.js` } }
      ]
    },
    {
      step_index: 5,
      type: 'TOOL_RESULT',
      status: withRework ? 'ERROR' : 'OK',
      created_at: t(30),
      content: withRework ? 'target content not found in the file' : 'Applied edit.'
    }
  ];

  if (withRework) {
    steps.push({
      step_index: 6,
      type: 'PLANNER_RESPONSE',
      created_at: t(40),
      content: 'Retrying edit on token-service.js.',
      tool_calls: [{ name: 'edit_file', args: { Path: `${wsPath}/src/auth/token-service.js` } }]
    });
  }
  if (withCorrection) {
    steps.push({
      step_index: steps.length + 1,
      type: 'USER_INPUT',
      created_at: t(50),
      content: '<USER_REQUEST>No, that is wrong, keep the refresh rotation check.</USER_REQUEST>'
    });
  }
  steps.push({
    step_index: steps.length + 1,
    type: 'PLANNER_RESPONSE',
    created_at: t(60),
    content: usedOkf ? 'Ran okf-maintain and updated concepts/auth-service.md.' : 'Done updating token-service.js.',
    tool_calls: usedOkf
      ? [{ name: 'run_command', args: { CommandLine: 'node okf-maintain/scripts/maintain.js' } }]
      : []
  });

  return { convId, steps };
}

test('Phase 1A: joinable telemetry writes inbox + non-destructive archive and survives --reset', () => {
  const tmp = makeTempDir('okf-eff-tel-');
  const telPath = path.join(tmp, 'telemetry.jsonl');
  const archPath = path.join(tmp, 'warehouse', 'telemetry-archive.jsonl');
  const statePath = path.join(tmp, 'learn-state.json');

  const prevEnv = {
    ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
    OKF_DISABLE_TELEMETRY: process.env.OKF_DISABLE_TELEMETRY,
    OKF_TELEMETRY_ARCHIVE_PATH: process.env.OKF_TELEMETRY_ARCHIVE_PATH
  };
  try {
    delete process.env.OKF_DISABLE_TELEMETRY;
    delete process.env.OKF_TELEMETRY_ARCHIVE_PATH;
    process.env.ANTIGRAVITY_CONVERSATION_ID = '00000000-0000-4000-8000-000000000011';

    coreMod.recordTelemetry({
      skill: 'okf-query',
      mode: 'file',
      query: 'src/auth/token-service.js',
      durationMs: 12,
      anomalies: []
    }, ['--telemetry', telPath]);

    assert.equal(fs.existsSync(telPath), true);
    assert.equal(fs.existsSync(archPath), true);
    const inboxLine = JSON.parse(fs.readFileSync(telPath, 'utf8').trim());
    assert.equal(inboxLine.conversationId, '00000000-0000-4000-8000-000000000011');
    assert.equal(inboxLine.runtime, 'antigravity');
    assert.ok(inboxLine.okfVersion);

    // Run okf-query CLI against eval fixture and verify matchedConcepts logging
    const qRes = spawnSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'okf-query', 'scripts', 'query.js'),
        '--bundle', path.join(REPO_ROOT, 'evals', 'fixtures', 'bundle', 'docs', 'okf'),
        '--file', 'src/auth/token-service.js',
        '--telemetry', telPath
      ],
      {
        cwd: path.join(REPO_ROOT, 'evals', 'fixtures', 'bundle'),
        encoding: 'utf8',
        env: {
          ...process.env,
          OKF_DISABLE_TELEMETRY: '0',
          ANTIGRAVITY_CONVERSATION_ID: '00000000-0000-4000-8000-000000000011'
        }
      }
    );
    assert.equal(qRes.status, 0);
    const archEvents = loadTelemetryArchive(archPath).events;
    assert.equal(archEvents.length, 2);
    assert.ok(Array.isArray(archEvents[1].matchedConcepts));
    assert.equal(archEvents[1].matchedConcepts[0].file, 'concepts/auth-service.md');

    // Run learn.js --reset and ensure archive stays intact while inbox is cleared
    const rRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'okf-learn', 'scripts', 'learn.js'), '--reset', '--telemetry', telPath, '--state', statePath],
      { encoding: 'utf8', env: { ...process.env, OKF_DISABLE_TELEMETRY: '0' } }
    );
    assert.equal(rRes.status, 0);
    assert.equal(fs.readFileSync(telPath, 'utf8').trim(), '');
    assert.equal(loadTelemetryArchive(archPath).events.length, 2);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 1B: efficacy proxies, incremental corpus warehouse, splits, and cohort statistics', () => {
  const tmp = makeTempDir('okf-eff-corpus-');
  const brainDir = path.join(tmp, 'brain');
  const warehouseDir = path.join(tmp, 'warehouse');
  const wsOkf = path.join(tmp, 'webapp-okf');
  const wsPlain = path.join(tmp, 'webapp-plain');
  fs.mkdirSync(path.join(wsOkf, 'docs', 'okf', 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(wsOkf, 'docs', 'okf', 'concepts', 'auth-service.md'), '---\ntitle: Auth Service\n---\n', 'utf8');
  fs.mkdirSync(wsPlain, { recursive: true });

  try {
    // 1. OKF-grounded edit session
    const s1 = makeAntigravityTranscript({
      convId: '00000000-0000-4000-8000-000000000101',
      wsPath: wsOkf,
      usedOkf: true,
      withRework: false,
      withCorrection: false,
      tsBase: '2026-12-01T10:00:00.000Z'
    });
    const s1Path = path.join(brainDir, s1.convId, '.system_generated', 'logs', 'transcript.jsonl');
    writeJsonl(s1Path, s1.steps);

    // 2. Non-OKF edit session with exploration reads, rework, and user correction
    const s2 = makeAntigravityTranscript({
      convId: '00000000-0000-4000-8000-000000000102',
      wsPath: wsPlain,
      usedOkf: false,
      withRework: true,
      withCorrection: true,
      tsBase: '2026-12-02T10:00:00.000Z'
    });
    writeJsonl(path.join(brainDir, s2.convId, '.system_generated', 'logs', 'transcript.jsonl'), s2.steps);

    // 3. Read-only non-OKF session must report usedOkf: false even though gates auto-pass
    const roId = '00000000-0000-4000-8000-000000000103';
    writeJsonl(path.join(brainDir, roId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-12-03T10:00:00Z', content: '<USER_REQUEST>Explain index.js</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-03T10:00:05Z', content: 'Reading index.js', tool_calls: [{ name: 'read_file', args: { Path: `${wsPlain}/index.js` } }] },
      { step_index: 3, type: 'TOOL_RESULT', created_at: '2026-12-03T10:00:06Z', content: 'Showing lines 1-5 of 5\nconsole.log(1);' },
      { step_index: 4, type: 'PLANNER_RESPONSE', created_at: '2026-12-03T10:00:10Z', content: 'It logs 1.' },
      { step_index: 5, type: 'USER_INPUT', created_at: '2026-12-03T10:00:20Z', content: '<USER_REQUEST>Thanks</USER_REQUEST>' },
      { step_index: 6, type: 'PLANNER_RESPONSE', created_at: '2026-12-03T10:00:25Z', content: 'You are welcome.' }
    ]);

    // First index: all 3 newly indexed
    const idx1 = indexCorpus({
      warehouseDir,
      brainDir,
      allWorkspaces: true,
      analyzeSingleTranscript: learnMod.analyzeSingleTranscript,
      discoverTranscriptCandidates: learnMod.discoverTranscriptCandidates
    });
    assert.equal(idx1.totalEntries, 3);
    assert.equal(idx1.indexedCount, 3);
    assert.equal(idx1.cachedCount, 0);

    const e1 = idx1.entries.find(e => e.conversationId === s1.convId);
    const e2 = idx1.entries.find(e => e.conversationId === s2.convId);
    const e3 = idx1.entries.find(e => e.conversationId === roId);

    assert.equal(e1.efficacy.usedOkf, true);
    assert.equal(e1.efficacy.readsBeforeFirstEdit, 0);
    assert.equal(e1.efficacy.reworkEdits, 0);
    assert.equal(e1.efficacy.citedInjectedConcepts, 1);
    assert.equal(e1.efficacy.conceptUtilizationRate, 1);

    // 4. Claude Code transcript with explicit cwd verifies Claude Code proxies + hasOkfBundleInWorkspace
    const ccId = '00000000-0000-4000-8000-000000000104';
    const ccPath = path.join(brainDir, 'proj-slug', `${ccId}.jsonl`);
    writeJsonl(ccPath, [
      { type: 'user', timestamp: '2026-12-04T10:00:00Z', cwd: wsOkf, message: { role: 'user', content: 'Fix auth middleware' } },
      { type: 'assistant', timestamp: '2026-12-04T10:00:05Z', cwd: wsOkf, message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'node okf-query/scripts/query.js --file src/auth/middleware.js' } }] } },
      { type: 'user', timestamp: '2026-12-04T10:00:06Z', cwd: wsOkf, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '=== OKF CONTEXT BLOCK (1 concept(s) found) ===\n\n[Concept: Auth Service]\nFile:        concepts/auth-service.md\n========================================\n' }] } },
      { type: 'assistant', timestamp: '2026-12-04T10:00:10Z', cwd: wsOkf, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Grounded in concepts/auth-service.md.' }, { type: 'tool_use', id: 'tu2', name: 'Edit', input: { file_path: `${wsOkf}/src/auth/middleware.js` } }] } }
    ]);
    const idxCc = indexCorpus({
      warehouseDir,
      brainDir,
      allWorkspaces: true,
      analyzeSingleTranscript: learnMod.analyzeSingleTranscript,
      discoverTranscriptCandidates: learnMod.discoverTranscriptCandidates
    });
    const eCc = idxCc.entries.find(e => e.conversationId === ccId);
    assert.equal(eCc.transcriptFormat, 'claude-code');
    assert.equal(eCc.efficacy.usedOkf, true);
    assert.equal(eCc.efficacy.hasOkfBundleInWorkspace, true);
    assert.equal(eCc.efficacy.readsBeforeFirstEdit, 0);
    assert.equal(eCc.efficacy.citedInjectedConcepts, 1);

    assert.equal(e2.efficacy.usedOkf, false);
    assert.equal(e2.efficacy.readsBeforeFirstEdit, 3);
    assert.equal(e2.efficacy.reworkEdits, 1);
    assert.ok(e2.efficacy.userCorrectionRate > 0);
    assert.ok(e1.efficacyScore > e2.efficacyScore);

    assert.equal(e3.efficacy.usedOkf, false);

    // Second index: 100% cache hit
    const idx2 = indexCorpus({
      warehouseDir,
      brainDir,
      allWorkspaces: true,
      analyzeSingleTranscript: learnMod.analyzeSingleTranscript,
      discoverTranscriptCandidates: learnMod.discoverTranscriptCandidates
    });
    assert.equal(idx2.indexedCount, 0);
    assert.equal(idx2.cachedCount, 4);

    // Touch mtime on s1: only s1 re-indexed
    const future = new Date(Date.now() + 10000);
    fs.utimesSync(s1Path, future, future);
    const idx3 = indexCorpus({
      warehouseDir,
      brainDir,
      allWorkspaces: true,
      analyzeSingleTranscript: learnMod.analyzeSingleTranscript,
      discoverTranscriptCandidates: learnMod.discoverTranscriptCandidates
    });
    assert.equal(idx3.indexedCount, 1);
    assert.equal(idx3.cachedCount, 3);

    // Cohort report & deterministic stats
    const report = computeCohortReport(idx3.entries, [], []);
    assert.equal(report.totals.totalConversations, 4);
    assert.equal(report.totals.splits.train + report.totals.splits.val + report.totals.splits.holdout, 4);
    assert.ok(report.cohorts.okfUsedVsNotUsed.efficacyScoreDelta > 0);

    const ciA = bootstrapMeanCI([10, 20, 30, 40, 50], { iterations: 200, seed: 7 });
    const ciB = bootstrapMeanCI([10, 20, 30, 40, 50], { iterations: 200, seed: 7 });
    assert.deepEqual(ciA, ciB);

    const mw = mannWhitneyU([90, 92, 95, 91, 94], [40, 45, 42, 48, 41]);
    assert.equal(mw.significant95, true);
    assert.ok(mw.pApprox < 0.05);

    // Turn-1 initial bug descriptions (before any assistant turn) must not count as userCorrections
    const turn1AgPath = path.join(tmp, 'turn1-ag.jsonl');
    writeJsonl(turn1AgPath, [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-12-05T10:00:00Z', content: '<USER_REQUEST>The service is still broken and should run in kiosk mode instead of desktop.</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-05T10:00:05Z', content: 'Checking the config.' }
    ]);
    const turn1Ag = learnMod.analyzeSingleTranscript(turn1AgPath, '00000000-0000-4000-8000-000000000201');
    assert.equal(turn1Ag.userCorrections.length, 0);
    assert.equal(turn1Ag.conversation.efficacy.userCorrectionRate, 0);

    const turn2AgPath = path.join(tmp, 'turn2-ag.jsonl');
    writeJsonl(turn2AgPath, [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-12-05T10:00:00Z', content: '<USER_REQUEST>The service is still broken and should run in kiosk mode instead of desktop.</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-05T10:00:05Z', content: 'Updated config.' },
      { step_index: 3, type: 'USER_INPUT', created_at: '2026-12-05T10:00:15Z', content: '<USER_REQUEST>No, that is wrong, keep the rotation check.</USER_REQUEST>' }
    ]);
    const turn2Ag = learnMod.analyzeSingleTranscript(turn2AgPath, '00000000-0000-4000-8000-000000000202');
    assert.equal(turn2Ag.userCorrections.length, 1);

    const turn1CcPath = path.join(tmp, 'turn1-cc.jsonl');
    writeJsonl(turn1CcPath, [
      { type: 'user', timestamp: '2026-12-05T10:00:00Z', cwd: wsPlain, message: { role: 'user', content: 'The service is still broken and should run in kiosk mode instead of desktop.' } },
      { type: 'assistant', timestamp: '2026-12-05T10:00:05Z', cwd: wsPlain, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Investigating.' }] } }
    ]);
    const turn1Cc = learnMod.analyzeSingleTranscript(turn1CcPath, '00000000-0000-4000-8000-000000000203');
    assert.equal(turn1Cc.userCorrections.length, 0);

    // Post-reset Turn-1 initial bug reports (even with leading timestampless Claude Code envelope records) must not trigger userCorrections
    const resetAtMs = Date.parse('2026-12-01T00:00:00Z');
    const turn1CcResetPath = path.join(tmp, 'turn1-cc-reset.jsonl');
    writeJsonl(turn1CcResetPath, [
      { type: 'last-prompt', lastPrompt: 'investigate service outage' },
      { type: 'mode', mode: 'code' },
      { type: 'permission-mode', permissionMode: 'default' },
      { type: 'user', timestamp: '2026-12-05T10:00:00Z', cwd: wsPlain, message: { role: 'user', content: 'The following was reported: the gateway is still broken and should be restarted instead of ignored.' } },
      { type: 'assistant', timestamp: '2026-12-05T10:00:05Z', cwd: wsPlain, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Investigating GatewayService.' }] } }
    ]);
    const turn1CcReset = learnMod.analyzeSingleTranscript(turn1CcResetPath, '00000000-0000-4000-8000-000000000204', { resetAtMs });
    assert.equal(turn1CcReset.userCorrections.length, 0);

    const turn1AgResetPath = path.join(tmp, 'turn1-ag-reset.jsonl');
    writeJsonl(turn1AgResetPath, [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-12-05T10:00:00Z', content: '<USER_REQUEST>The service is still broken and should run in kiosk mode instead of desktop.</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-05T10:00:05Z', content: 'Checking ServiceAlpha config.' }
    ]);
    const turn1AgReset = learnMod.analyzeSingleTranscript(turn1AgResetPath, '00000000-0000-4000-8000-000000000205', { resetAtMs });
    assert.equal(turn1AgReset.userCorrections.length, 0);

    // Genuinely continued session across resetAtMs must still flag a post-reset corrective turn
    const contResetPath = path.join(tmp, 'cont-ag-reset.jsonl');
    writeJsonl(contResetPath, [
      { step_index: 1, type: 'USER_INPUT', created_at: '2026-11-30T23:55:00Z', content: '<USER_REQUEST>Check ServiceAlpha config.</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-11-30T23:55:10Z', content: 'Updated ServiceAlpha config.' },
      { step_index: 3, type: 'USER_INPUT', created_at: '2026-12-05T10:00:00Z', content: '<USER_REQUEST>No, that is wrong, revert the timeout change.</USER_REQUEST>' },
      { step_index: 4, type: 'PLANNER_RESPONSE', created_at: '2026-12-05T10:00:10Z', content: 'Reverting.' }
    ]);
    const contReset = learnMod.analyzeSingleTranscript(contResetPath, '00000000-0000-4000-8000-000000000206', { resetAtMs });
    assert.equal(contReset.userCorrections.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 2: offline golden eval suite passes all splits without saturation and eval-miner sanitizes local identifiers', () => {
  const report = evalMod.runEvaluation({ repoRoot: REPO_ROOT });
  assert.ok(report.complexity.normalizedComplexity > 0);
  for (const sp of ['train', 'val', 'holdout', 'all']) {
    const s = report.splits[sp];
    assert.ok(s.retrieval.recallAt3 >= 0.75, `${sp} recallAt3=${s.retrieval.recallAt3}`);
    assert.ok(s.retrieval.ceilingFitRate === 1, `${sp} ceilingFitRate=${s.retrieval.ceilingFitRate}`);
    assert.ok(s.classifier.pureOkfShellF1 >= 0.85, `${sp} pureOkfShellF1=${s.classifier.pureOkfShellF1}`);
    assert.ok(s.rawCompositeScore >= 72, `${sp} rawCompositeScore=${s.rawCompositeScore}`);
  }
  assert.ok(
    report.splits.all.rawCompositeScore < 98.5,
    `Expected non-saturated eval suite (< 98.5 raw), got ${report.splits.all.rawCompositeScore}`
  );

  const driveSample = 'file://' + '/C:/Users/alice/webapp/app.js';
  const ipSample = '192.' + '168.1.50';
  const uuidSample = '12345678-' + '1234-4234-8234-123456789abc';
  const raw = `Error reading ${driveSample} from ${ipSample} in session ${uuidSample}`;
  const cleaned = learnMod.sanitizeTextForPublicEval(raw, ['alice', 'secretproj']);
  assert.ok(!cleaned.includes('C:/Users/alice'));
  assert.ok(!cleaned.includes(ipSample));
  assert.ok(!cleaned.includes(uuidSample));
  assert.ok(cleaned.includes('192.0.2.10'));
  assert.ok(cleaned.includes('00000000-0000-4000-8000-000000000001'));
});

test('Phase 3: stratified judge queue, schema validation, and external --judge-cmd runner', () => {
  const tmp = makeTempDir('okf-eff-judge-');
  try {
    const entries = [
      { conversationId: 'hf1', isSubstantive: true, efficacyScore: 40, efficacy: { usedOkf: true }, friction: { queryMisses: [{ mode: 'file', missedTarget: 'a.js' }] }, userCorrections: [{ step: 1, excerpt: 'wrong' }], gateCompliance: { scorePercent: 50 } },
      { conversationId: 'hf2', isSubstantive: true, efficacyScore: 55, efficacy: { usedOkf: true }, friction: { queryMisses: [] }, userCorrections: [{ step: 1, excerpt: 'no' }], gateCompliance: { scorePercent: 75 } },
      { conversationId: 'cl1', isSubstantive: true, efficacyScore: 95, efficacy: { usedOkf: true }, friction: { queryMisses: [] }, userCorrections: [], gateCompliance: { scorePercent: 100 } },
      { conversationId: 'no1', isSubstantive: true, efficacyScore: 70, efficacy: { usedOkf: false }, friction: { queryMisses: [] }, userCorrections: [], gateCompliance: { scorePercent: 100 } }
    ];

    assert.throws(() => recordJudgment(tmp, {
      conversationId: 'hf1',
      okfAttribution: 'invalid_enum',
      rootCauseBucket: 'skill_tooling',
      confidence: 0.9
    }));

    recordJudgment(tmp, {
      conversationId: 'hf2',
      okfAttribution: 'hurt_noise',
      rootCauseBucket: 'bundle_gap',
      confidence: 0.85,
      missedKnowledge: 'Missing auth constraint'
    });
    assert.equal(loadJudgments(tmp).length, 1);

    const queue = buildStratifiedJudgeQueue({ entries, judgments: loadJudgments(tmp), limit: 3 });
    assert.equal(queue.totalUnjudged, 3);
    assert.equal(queue.packets.some(p => p.conversationId === 'hf2'), false);
    assert.equal(queue.packets[0].stratum, 'high_friction');
    assert.equal(queue.packets[0].conversationId, 'hf1');

    const stubCmd = `"${process.execPath}" -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(JSON.stringify({conversationId:d.conversationId,okfAttribution:'helped',rootCauseBucket:'non_okf',confidence:0.8}))"`;
    const runRes = runExternalJudge({ packets: queue.packets, judgeCmd: stubCmd, warehouseDir: tmp });
    assert.equal(runRes.errors.length, 0);
    assert.equal(runRes.recorded.length, 3);
    assert.equal(loadJudgments(tmp).length, 4);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4: convergence verdicts, patience dormancy, drift wakeup, canary check, and dry-run dispatch', () => {
  const mkEval = (valRet, valCls, holdRet, holdCls, normComp) => {
    const valRaw = 0.55 * valRet + 0.45 * valCls;
    const holdRaw = 0.55 * holdRet + 0.45 * holdCls;
    return {
      complexity: { normalizedComplexity: normComp },
      splits: {
        train: { retrieval: { retrievalScore: valRet, failures: [] }, classifier: { classifierScore: valCls, failures: [] }, rawCompositeScore: valRaw, regularizedScore: valRaw - 1.5 * normComp },
        val: { retrieval: { retrievalScore: valRet, failures: [] }, classifier: { classifierScore: valCls, failures: [] }, rawCompositeScore: valRaw, regularizedScore: valRaw - 1.5 * normComp },
        holdout: { retrieval: { retrievalScore: holdRet, failures: [] }, classifier: { classifierScore: holdCls, failures: [] }, rawCompositeScore: holdRaw, regularizedScore: holdRaw - 1.5 * normComp }
      }
    };
  };

  const base = mkEval(90, 90, 90, 90, 1.0);
  // Accept lift >= minEpsilon
  const better = mkEval(94, 90, 91, 90, 1.0);
  assert.equal(evaluateCandidateVerdict({ baselineEval: base, candidateEval: better, gate1Passed: true }).decision, 'accepted');

  // Reject Gate 1 failure
  assert.equal(evaluateCandidateVerdict({ baselineEval: base, candidateEval: better, gate1Passed: false }).decision, 'rejected');

  // Reject sub-epsilon noise
  const tiny = mkEval(90.2, 90.2, 90, 90, 1.0);
  assert.equal(evaluateCandidateVerdict({ baselineEval: base, candidateEval: tiny, gate1Passed: true }).decision, 'rejected');

  // Reject complexity bloat erasing gain
  const bloated = mkEval(91, 90, 90, 90, 2.0);
  assert.equal(evaluateCandidateVerdict({ baselineEval: base, candidateEval: bloated, gate1Passed: true }).decision, 'rejected');

  // Accept Occam simplification cycle
  const simpler = mkEval(90, 90, 90, 90, 0.8);
  assert.equal(evaluateCandidateVerdict({ baselineEval: base, candidateEval: simpler, gate1Passed: true, isSimplification: true }).decision, 'accepted');

  // Reject holdout regression on 3rd accepted experiment audit
  const overfit = mkEval(94, 90, 85, 90, 1.0);
  const ovRes = evaluateCandidateVerdict({ baselineEval: base, candidateEval: overfit, gate1Passed: true, acceptedSoFar: 2 });
  assert.equal(ovRes.decision, 'rejected');
  assert.match(ovRes.reason, /overfitting_holdout_regression/);

  // Patience -> dormant
  const statePat = { ...createInitialState(), mode: 'active', patienceCount: 5 };
  const dormantRes = evaluateConvergenceStatus({
    state: statePat,
    corpusReport: { totals: { unrecognizedCount: 0, p95TelemetryLatencyMs: 20 }, failureClusters: [{ id: 'file-miss', frequency: 1 }], judgeSummary: {}, compositeScore: { rollingLast20Okf: { count: 10, mean: 80 }, okfUsedStdDev: 4 } },
    evalReport: base
  });
  assert.equal(dormantRes.mode, 'dormant');
  assert.equal(selectNextHypothesis({ corpusReport: {}, evalReport: base, convergenceStatus: dormantRes }).action, 'stop');

  // Irreducible floor -> dormant
  const perfectEval = mkEval(100, 100, 100, 100, 0.9);
  const floorRes = evaluateConvergenceStatus({
    state: createInitialState(),
    corpusReport: { totals: { unrecognizedCount: 0, p95TelemetryLatencyMs: 12 }, failureClusters: [], judgeSummary: { hurtRate: 0, absentNeededRate: 0 }, compositeScore: { rollingLast20Okf: { count: 10, mean: 95 }, okfUsedStdDev: 2 } },
    evalReport: perfectEval
  });
  assert.equal(floorRes.mode, 'dormant');

  // Dormant -> active wakeup on rolling drift drop
  const wakeRes = evaluateConvergenceStatus({
    state: { ...createInitialState(), mode: 'dormant', baselineEfficacyScore: 90, baselineEfficacyStdDev: 3 },
    corpusReport: { totals: { unrecognizedCount: 0, p95TelemetryLatencyMs: 12 }, failureClusters: [], judgeSummary: {}, compositeScore: { rollingLast20Okf: { count: 10, mean: 72 }, okfUsedStdDev: 3 } },
    evalReport: perfectEval
  });
  assert.equal(wakeRes.mode, 'active');
  assert.ok(wakeRes.wakeupReason);

  // Plateau-dormant state stays dormant when holdout score is steady, wakes on >2.0 drop
  const steadyHoldoutEval = mkEval(87, 87, 87, 87, 1.0);
  const droppedHoldoutEval = mkEval(87, 87, 84.5, 84.5, 1.0);
  const stayDormant = evaluateConvergenceStatus({
    state: { ...createInitialState(), mode: 'dormant', patienceCount: 5, baselineHoldoutEvalScore: 87 },
    corpusReport: { totals: { unrecognizedCount: 0, p95TelemetryLatencyMs: 12 }, failureClusters: [], judgeSummary: {}, compositeScore: { rollingLast20Okf: { count: 0, mean: null }, okfUsedStdDev: 0 } },
    evalReport: steadyHoldoutEval
  });
  assert.equal(stayDormant.mode, 'dormant');
  const wakeHoldout = evaluateConvergenceStatus({
    state: { ...createInitialState(), mode: 'dormant', patienceCount: 5, baselineHoldoutEvalScore: 87 },
    corpusReport: { totals: { unrecognizedCount: 0, p95TelemetryLatencyMs: 12 }, failureClusters: [], judgeSummary: {}, compositeScore: { rollingLast20Okf: { count: 0, mean: null }, okfUsedStdDev: 0 } },
    evalReport: droppedHoldoutEval
  });
  assert.equal(wakeHoldout.mode, 'active');
  assert.match(wakeHoldout.wakeupReason, /Holdout eval score dropped/);

  // Canary check detects regression
  const canaryEntries = [
    ...Array.from({ length: 6 }, (_, i) => ({ isSubstantive: true, efficacyScore: 90 + (i % 2), telemetryJoined: { okfVersions: ['1.9.5'] } })),
    ...Array.from({ length: 6 }, (_, i) => ({ isSubstantive: true, efficacyScore: 60 + (i % 2), telemetryJoined: { okfVersions: ['1.10.0'] } }))
  ];
  assert.equal(evaluateCanaryHealth({ entries: canaryEntries, targetVersion: '1.10.0' }).verdict, 'regression');

  // Dispatch payload format
  const payload = buildAntigravityDispatchPayload({
    hypothesisBrief: { cycleType: 'optimization', track: 'skill', clusterId: 'query-truncation', hypothesis: 'Fix truncation' },
    projectId: 'proj-1',
    model: 'pro'
  });
  assert.equal(payload.projectId, 'proj-1');
  assert.ok(payload.tags.includes('okf-self-improve'));

  // CLI --dispatch-antigravity --dry-run skips when dormant
  const tmp = makeTempDir('okf-eff-cli-');
  try {
    fs.writeFileSync(path.join(tmp, 'convergence-state.json'), JSON.stringify({ mode: 'dormant', patienceCount: 5, lastReason: 'Plateau' }), 'utf8');
    const brainEmpty = path.join(tmp, 'empty-brain');
    fs.mkdirSync(brainEmpty, { recursive: true });
    const dryRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'okf-learn', 'scripts', 'self-improve.js'), '--dispatch-antigravity', '--dry-run', '--warehouse', tmp, '--json'],
      { encoding: 'utf8', env: { ...process.env, OKF_BRAIN_DIR: brainEmpty, OKF_DISABLE_TELEMETRY: '1' } }
    );
    assert.equal(dryRes.status, 0);
    const parsed = JSON.parse(dryRes.stdout);
    assert.equal(parsed.skipped, true);
    assert.equal(parsed.mode, 'dormant');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
