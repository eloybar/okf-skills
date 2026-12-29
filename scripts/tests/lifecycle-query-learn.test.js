'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { SCRIPTS, SUITE_VERSION, STEERING_VERSION, createTempDir, initGitRepo, cleanupDir } = require('./helpers.js');

test('OKF lifecycle query, telemetry & learn (Steps 21-23): ranking, budgeting, telemetry nudge, okf-learn audit', () => {
  const tempDir = createTempDir('okf-lifecycle-query-learn-');
  const scripts = SCRIPTS;
  const maintainMod = require(scripts.maintain);
  initGitRepo(tempDir);
  fs.writeFileSync(path.join(tempDir, 'README.md'), '# Sandbox\n', 'utf8');
  execSync('git add . && git commit -m "chore: init"', { cwd: tempDir, stdio: 'ignore' });

  try {
  console.log('Step 21: Testing okf-query primary vs secondary ranking, basename fallback, search output budgeting, and batched git log...');

  const queryPerfWorkspace = path.join(tempDir, 'query-perf-project');
  const queryPerfBundle = path.join(queryPerfWorkspace, 'okf');
  fs.mkdirSync(path.join(queryPerfBundle, 'z_frontend'), { recursive: true });
  fs.mkdirSync(path.join(queryPerfBundle, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(queryPerfWorkspace, 'src', 'routes'), { recursive: true });
  fs.writeFileSync(path.join(queryPerfWorkspace, 'admin_panel.js'), 'console.log("admin panel");\n');
  fs.writeFileSync(path.join(queryPerfWorkspace, 'src', 'routes', 'settings_route.js'), 'console.log("settings route");\n');
  fs.writeFileSync(path.join(queryPerfBundle, 'index.md'), '---\nokf_version: 0.2\n---\n# Query Perf OKF\n\n## Concepts\n\n## Not yet specified\n');
  fs.writeFileSync(path.join(queryPerfBundle, 'log.md'), '# Log\n');

  for (let i = 1; i <= 5; i++) {
    fs.writeFileSync(
      path.join(queryPerfBundle, 'specs', `a_spec_${i}.md`),
      `---\ntype: Specification\ntitle: Secondary Spec ${i}\ndescription: Cross-cutting specification ${i} referencing admin_panel.\nresource: src/routes/settings_route.js\nsources:\n  - admin_panel.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec ${i}\n\nSECONDARY_BODY_MARKER_${i} mentions global config store admin settings in body text.\n`
    );
  }

  fs.writeFileSync(
    path.join(queryPerfBundle, 'z_frontend', 'z_admin_panel.md'),
    `---\ntype: Module\ntitle: Primary Admin Panel Module\ndescription: Global config store admin panel primary module.\nresource: admin_panel.js\ntags: [global, config, store, admin]\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Primary Admin Panel Module\n\nPRIMARY_ADMIN_PANEL_BODY_MARKER with full architectural details.\n`
  );

  fs.writeFileSync(
    path.join(queryPerfBundle, 'specs', 'a_spec_6.md'),
    `---\ntype: Specification\ntitle: Secondary Spec 6\ndescription: Another spec.\nresource: src/routes/settings_route.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec 6\n\nSECONDARY_BODY_MARKER_6 also mentions global config store admin in body.\n`
  );

  // 21a. Primary resource concept must rank FIRST on --file admin_panel.js, and secondary sources: beyond top 3 must be compact unless --full is passed
  const fileQueryOut = execSync(`node "${scripts.query}" --file admin_panel.js`, { cwd: queryPerfWorkspace }).toString();
  const primaryPos = fileQueryOut.indexOf('[Concept: Primary Admin Panel Module]');
  const firstSecondaryPos = fileQueryOut.indexOf('[Concept: Secondary Spec 1]');
  assert.ok(primaryPos !== -1 && firstSecondaryPos !== -1 && primaryPos < firstSecondaryPos, 'Primary resource: concept must appear before secondary sources: concepts');
  assert.ok(fileQueryOut.includes('PRIMARY_ADMIN_PANEL_BODY_MARKER'), 'Primary resource concept body must be included in full');
  assert.ok(!fileQueryOut.includes('SECONDARY_BODY_MARKER_5'), 'Secondary sources: concepts beyond top 3 budget must omit full body by default');
  assert.ok(fileQueryOut.includes('Matched via secondary sources: binding'), 'Compacted secondary concepts must include explanatory summary note');

  const fileQueryFullOut = execSync(`node "${scripts.query}" --file admin_panel.js --full`, { cwd: queryPerfWorkspace }).toString();
  assert.ok(fileQueryFullOut.includes('SECONDARY_BODY_MARKER_5'), '--full must print full bodies for all secondary sources: concepts');

  // 21b. Suffix / Basename fallback when agent guesses wrong directory prefix (e.g. js/admin_panel.js or routes/settings_route.js)
  const basenameQueryOut = execSync(`node "${scripts.query}" --file js/admin_panel.js`, { cwd: queryPerfWorkspace }).toString();
  assert.ok(basenameQueryOut.includes('[Concept: Primary Admin Panel Module]'), 'okf-query --file js/admin_panel.js must resolve admin_panel.js via basename fallback');

  const suffixQueryOut = execSync(`node "${scripts.query}" --file routes/settings_route.js`, { cwd: queryPerfWorkspace }).toString();
  assert.ok(suffixQueryOut.includes('[Concept: Secondary Spec 1]'), 'okf-query --file routes/settings_route.js must resolve src/routes/settings_route.js via suffix/basename fallback');

  // 21c. Search header-weighted ranking and top-5 full-body budget
  const searchOut = execSync(`node "${scripts.query}" --search "global config store admin"`, { cwd: queryPerfWorkspace }).toString();
  const searchPrimaryPos = searchOut.indexOf('[Concept: Primary Admin Panel Module]');
  const searchSpec1Pos = searchOut.indexOf('[Concept: Secondary Spec 1]');
  assert.ok(searchPrimaryPos !== -1 && searchPrimaryPos < searchSpec1Pos, 'Concept matching search tokens in title/tags/description must rank above body-only matches');
  assert.ok(searchOut.includes('[Concept: Secondary Spec 6]'), 'All matching concepts must still have their header block listed in search output');
  assert.ok(!searchOut.includes('SECONDARY_BODY_MARKER_6'), 'Search matches ranked #6+ must omit full body by default');
  assert.ok(searchOut.includes('Additional search match ['), 'Compacted search matches #6+ must include explanatory summary note');

  const searchFullOut = execSync(`node "${scripts.query}" --search "global config store admin" --full`, { cwd: queryPerfWorkspace }).toString();
  assert.ok(searchFullOut.includes('SECONDARY_BODY_MARKER_6'), '--search with --full must include all matched bodies');

  // 21d. Batched git log commit timestamp map in maintain.js and lint.js
  const lintMod = require(scripts.lint);
  assert.strictEqual(typeof maintainMod.getRepoCommitTimeMap, 'function', 'maintain.js must export getRepoCommitTimeMap');
  assert.strictEqual(typeof lintMod.getRepoCommitTimeMap, 'function', 'lint.js must export getRepoCommitTimeMap');
  const repoCommitMap = maintainMod.getRepoCommitTimeMap(tempDir);
  assert.ok(repoCommitMap instanceof Map && repoCommitMap.size > 0, 'getRepoCommitTimeMap must populate commit timestamps in batch');
  console.log('✓ okf-query primary ranking, basename fallback, search output budgeting, and batched git log verified.');

  // === STEP 22: SKILL SELF-IMPROVEMENT TELEMETRY, PRE-COMPLETION NUDGE & --EVALUATE ANALYZER ===
  console.log('Step 22: Testing passive skill telemetry (~/.okf/telemetry.jsonl), maintain.js anomaly nudge, and maintain.js --evaluate...');

  const customTelemetryPath = path.join(tempDir, 'custom-telemetry', 'telemetry.jsonl');
  const telEnv = { ...process.env, OKF_TELEMETRY_PATH: customTelemetryPath, OKF_DISABLE_TELEMETRY: '0' };

  // 22a. Trigger a query miss and a basename fallback rescue in queryPerfWorkspace
  execSync(`node "${scripts.query}" --file unknown_folder/totally_missing_file.js`, { cwd: queryPerfWorkspace, env: telEnv });
  execSync(`node "${scripts.query}" --file js/admin_panel.js`, { cwd: queryPerfWorkspace, env: telEnv });

  assert.ok(fs.existsSync(customTelemetryPath), 'OKF scripts must create and append to telemetry.jsonl');
  const telLines = fs.readFileSync(customTelemetryPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.strictEqual(telLines.length, 2, 'Two query invocations must produce 2 telemetry records');
  assert.ok(telLines[0].anomalies.includes('query_miss'), 'First query must record query_miss anomaly');
  assert.ok(telLines[1].anomalies.includes('fallback_used'), 'Second query must record fallback_used anomaly');

  // 22b. Running maintain.js in queryPerfWorkspace must emit the self-improvement nudge once, and not repeat on a clean second run
  const maintainNudgeOut1 = execSync(`node "${scripts.maintain}"`, { cwd: queryPerfWorkspace, env: telEnv }).toString();
  assert.ok(maintainNudgeOut1.includes('[OKF Self-Improvement]'), 'maintain.js must print [OKF Self-Improvement] nudge when session anomalies exist');
  assert.ok(maintainNudgeOut1.includes('1 query miss'), 'maintain.js nudge must summarize the query miss count');
  assert.ok(maintainNudgeOut1.includes('okf-learn'), 'maintain.js nudge must direct the agent to invoke okf-learn');
  assert.ok(maintainNudgeOut1.includes('unknown_folder/totally_missing_file.js'), 'maintain.js nudge must include the missed query target');

  const maintainNudgeOut2 = execSync(`node "${scripts.maintain}"`, { cwd: queryPerfWorkspace, env: telEnv }).toString();
  assert.ok(!maintainNudgeOut2.includes('[OKF Self-Improvement]'), 'maintain.js must not repeat nudge when no new anomalies occurred since last maintain sync');

  // 22c. Create a mock conversation transcript and run maintain.js --evaluate
  const mockBrainDir = path.join(tempDir, 'mock-brain');
  const mockConvId = 'conv-eval-test-001';
  const mockConvDir = path.join(mockBrainDir, mockConvId, '.system_generated');
  fs.mkdirSync(path.join(mockConvDir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(mockConvDir, 'steps', '3'), { recursive: true });

  // Write a >50KB step output file to simulate context bloat truncation
  // Write a >50KB step output file to simulate context bloat truncation, plus a >50KB non-OKF test log and a 15KB sub-threshold OKF block
  fs.writeFileSync(path.join(mockConvDir, 'steps', '3', 'output.txt'), '=== OKF CONTEXT BLOCK (15 concept(s) found) ===\n' + 'X'.repeat(55000));
  fs.mkdirSync(path.join(mockConvDir, 'steps', '8'), { recursive: true });
  fs.writeFileSync(path.join(mockConvDir, 'steps', '8', 'output.txt'), 'PASS tests/batch-import.test.js\n' + 'J'.repeat(60000));
  fs.mkdirSync(path.join(mockConvDir, 'steps', '9'), { recursive: true });
  fs.writeFileSync(path.join(mockConvDir, 'steps', '9', 'output.txt'), '=== OKF CONTEXT BLOCK (2 concept(s) found) ===\n' + 'Y'.repeat(15000));

  const mockTranscriptSteps = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-11-04T20:00:00Z',
      content: '<USER_REQUEST>fix slow save</USER_REQUEST>'
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-11-04T20:00:05Z',
      input_tokens: 5000,
      cache_read_tokens: 10000,
      output_tokens: 300,
      tool_calls: [
        { name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift; node okf-query/scripts/query.js --file js/missing_guess.js' } },
        { name: 'run_command', args: { CommandLine: 'node okf-query/scripts/query.js --search "broad query"' } }
      ]
    },
    {
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-04T20:00:08Z',
      content: 'OKF Linting Passed Successfully!\nNo matching OKF concepts found for file: js\\missing_guess.js'
    },
    {
      step_index: 3,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-04T20:00:10Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${path.join(mockConvDir, 'steps', '3', 'output.txt').replace(/\\/g, '/')}.`
    },
    {
      step_index: 4,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-11-04T20:01:00Z',
      input_tokens: 6000,
      cache_read_tokens: 15000,
      output_tokens: 400,
      tool_calls: [
        { name: 'edit_file', args: { Path: 'D:\\repo\\admin.js' } },
        { name: 'run_command', args: { CommandLine: 'node okf-maintain/scripts/maintain.js; node okf-lint/scripts/lint.js --drift' } }
      ]
    },
    {
      step_index: 5,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'ERROR',
      created_at: '2026-11-04T20:01:02Z',
      content: 'Encountered error in step execution: target content not found in the file; the Target must exactly match existing file text'
    },
    {
      step_index: 6,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-04T20:01:12Z',
      content: 'Tool is running as a background task with task id: conv-eval-test-001/task-6\nTask Description: node okf-maintain/scripts/maintain.js; node okf-lint/scripts/lint.js --drift'
    },
    {
      step_index: 7,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-11-04T20:02:00Z',
      input_tokens: 4000,
      cache_read_tokens: 20000,
      output_tokens: 250,
      content: '**OKF Check:** Cited concepts `frontend/admin-dashboard.md`.'
    },
    {
      step_index: 8,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-04T20:02:05Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${path.join(mockConvDir, 'steps', '8', 'output.txt').replace(/\\/g, '/')}.`
    },
    {
      step_index: 9,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-04T20:02:10Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${path.join(mockConvDir, 'steps', '9', 'output.txt').replace(/\\/g, '/')}.`
    }
  ];
  fs.writeFileSync(
    path.join(mockConvDir, 'logs', 'transcript.jsonl'),
    mockTranscriptSteps.map(s => JSON.stringify(s)).join('\n') + '\n'
  );

  const evalJsonOut = JSON.parse(
    execSync(`node "${scripts.maintain}" --evaluate ${mockConvId} --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: telEnv
    }).toString()
  );
  assert.strictEqual(evalJsonOut.conversation.conversationId, mockConvId, '--evaluate must identify target conversation ID');
  assert.strictEqual(evalJsonOut.conversation.gateCompliance.scorePercent, 100, 'Gate compliance must be 100% when all 4 gates are present');
  assert.strictEqual(evalJsonOut.conversation.friction.queryMisses.length, 1, '--evaluate must detect query miss in transcript');
  assert.ok(evalJsonOut.conversation.friction.queryMisses[0].missedTarget.includes('missing_guess.js'), '--evaluate must extract missed file path');
  assert.strictEqual(evalJsonOut.conversation.friction.contextBloat.length, 1, '--evaluate must detect truncated >40KB context bloat');
  assert.ok(evalJsonOut.conversation.friction.contextBloat[0].bytes >= 55000, '--evaluate must measure truncated step output bytes');
  assert.strictEqual(evalJsonOut.conversation.friction.slowCommands.length, 1, '--evaluate must detect backgrounded OKF command');
  assert.strictEqual(evalJsonOut.conversation.friction.toolErrors.editFileTargetNotFound, 1, '--evaluate must count edit_file target-not-found errors');
  assert.ok(Array.isArray(evalJsonOut.recommendations) && evalJsonOut.recommendations.length >= 2, '--evaluate must synthesize actionable recommendations');

  const evalTextOut = execSync(`node "${scripts.maintain}" --evaluate --latest --brain-dir "${mockBrainDir}"`, {
    cwd: queryPerfWorkspace,
    env: telEnv
  }).toString();
  assert.ok(evalTextOut.includes('OKF Skill Self-Improvement Report'), 'Human-readable --evaluate --latest must render report header');
  assert.ok(evalTextOut.includes(mockConvId), '--evaluate --latest must select the most recent conversation');

  // 22d. --evaluate --reset clears telemetry log
  execSync(`node "${scripts.maintain}" --evaluate --reset`, { cwd: queryPerfWorkspace, env: telEnv });
  // 22d. --evaluate --reset clears telemetry log
  execSync(`node "${scripts.maintain}" --evaluate --reset`, { cwd: queryPerfWorkspace, env: telEnv });
  assert.strictEqual(fs.readFileSync(customTelemetryPath, 'utf8').trim(), '', '--evaluate --reset must clear telemetry.jsonl');

  // 22e. Multi-file --file deduplication and cumulative total output budget (<32KB default vs >40KB --full)
  const multiFileOut = execSync(`node "${scripts.query}" --file admin_panel.js,src/routes/settings_route.js`, { cwd: queryPerfWorkspace, env: telEnv }).toString();
  assert.ok(multiFileOut.includes('[Concept: Primary Admin Panel Module]'), 'Multi-file query must include Primary Admin Panel Module');
  assert.ok(multiFileOut.includes('[Concept: Secondary Spec 1]'), 'Multi-file query must include Secondary Spec 1');
  const spec1Occurrences = multiFileOut.split('[Concept: Secondary Spec 1]').length - 1;
  assert.strictEqual(spec1Occurrences, 1, 'Multi-file query must deduplicate concepts matching multiple queried files');

  for (let i = 1; i <= 4; i++) {
    fs.writeFileSync(
      path.join(queryPerfBundle, 'specs', `a_spec_${i}.md`),
      `---\ntype: Specification\ntitle: Secondary Spec ${i}\ndescription: Heavy spec ${i}.\nresource: src/routes/settings_route.js\nsources:\n  - admin_panel.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec ${i}\n\n` + `HEAVY_SECTION_${i}_`.repeat(600) + '\n'
    );
  }
  const budgetedHeavyOut = execSync(`node "${scripts.query}" --file src/routes/settings_route.js`, { cwd: queryPerfWorkspace, env: telEnv }).toString();
  assert.ok(Buffer.byteLength(budgetedHeavyOut, 'utf8') < 32000, 'Default cumulative query budget must keep multi-concept output well under the 40KB bloat threshold');
  const fullHeavyOut = execSync(`node "${scripts.query}" --file src/routes/settings_route.js --full`, { cwd: queryPerfWorkspace, env: telEnv }).toString();
  assert.ok(Buffer.byteLength(fullHeavyOut, 'utf8') > 40000, '--full must bypass cumulative output budget and print all concept bodies');

  // === STEP 23: OKF-LEARN SKILL (SESSION AUDIT, LEARNING SIGNALS & --BIND AUTO-REMEDIATION) ===
  console.log('Step 23: Testing okf-learn skill (session audit, qualitative learning signals, and --bind auto-remediation)...');
  assert.ok(fs.existsSync(path.resolve(__dirname, '../../okf-learn/SKILL.md')), 'okf-learn/SKILL.md must exist');
  assert.ok(fs.existsSync(scripts.learn), 'okf-learn/scripts/learn.js must exist');

  // Add a corrective user turn to mockTranscriptSteps and write oversized concept (>12KB) in queryPerfBundle
  fs.writeFileSync(
    path.join(queryPerfBundle, 'specs', 'oversized_spec.md'),
    `---\ntype: Specification\ntitle: Oversized Spec\ndescription: Spec over 12KB.\nresource: src/routes/settings_route.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Oversized Spec\n\n` + 'Z'.repeat(13500) + '\n'
  );
  const learnSteps = [
    ...mockTranscriptSteps,
    {
      step_index: 10,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-11-04T20:03:00Z',
      content: '<USER_REQUEST>No, instead of hardcoding the path use resolveResourceLocalPath because Windows paths fail otherwise.</USER_REQUEST>'
    }
  ];
  fs.writeFileSync(
    path.join(mockConvDir, 'logs', 'transcript.jsonl'),
    learnSteps.map(s => JSON.stringify(s)).join('\n') + '\n'
  );

  const learnJsonOut = JSON.parse(
    execSync(`node "${scripts.learn}" ${mockConvId} --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: telEnv
    }).toString()
  );
  assert.strictEqual(learnJsonOut.conversation.conversationId, mockConvId, 'okf-learn must evaluate target conversation');
  assert.ok(
    learnJsonOut.learningSignals && Array.isArray(learnJsonOut.learningSignals.userCorrections) && learnJsonOut.learningSignals.userCorrections.length >= 1,
    'okf-learn must extract qualitative userCorrections from transcript'
  );
  assert.ok(
    Array.isArray(learnJsonOut.learningSignals.oversizedConcepts) && learnJsonOut.learningSignals.oversizedConcepts.some(c => c.file.includes('oversized_spec.md')),
    'okf-learn must identify oversized concepts (>12KB) in bundle'
  );

  // Test okf-learn --bind <file> --concept <concept> auto-remediation
  fs.writeFileSync(path.join(queryPerfWorkspace, 'src', 'new_bound_helper.js'), 'module.exports = {};\n');
  const bindJsonOut = JSON.parse(
    execSync(`node "${scripts.learn}" --bind src/new_bound_helper.js --concept z_frontend/z_admin_panel.md --json`, {
      cwd: queryPerfWorkspace,
      env: telEnv
    }).toString()
  );
  assert.strictEqual(bindJsonOut.success, true, 'okf-learn --bind must succeed');
  assert.strictEqual(bindJsonOut.bound, true, 'okf-learn --bind must report bound: true');
  const boundQueryOut = execSync(`node "${scripts.query}" --file src/new_bound_helper.js`, {
    cwd: queryPerfWorkspace,
    env: telEnv
  }).toString();
  assert.ok(boundQueryOut.includes('[Concept: Primary Admin Panel Module]'), 'okf-query --file must resolve concept after okf-learn --bind');

  // Test okf-learn cross-repo skill-learnings.jsonl queue (--note), smart --latest skipping short meta-chats, and --recent multi-session summary
  const customLearningsPath = path.join(tempDir, 'custom-telemetry', 'skill-learnings.jsonl');
  const learnEnv = { ...telEnv, OKF_SKILL_LEARNINGS_PATH: customLearningsPath };
  const noteJsonOut = JSON.parse(
    execSync(`node "${scripts.learn}" --note "Add primary resource ranking" --skill okf-query --category ranking --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.strictEqual(noteJsonOut.success, true, 'okf-learn --note must succeed');
  assert.ok(fs.existsSync(customLearningsPath), 'okf-learn --note must create skill-learnings.jsonl');

  // Create a newer 2-step meta-conversation in mockBrainDir and verify --latest skips it in favor of substantive conv-eval-test-001
  const metaConvId = 'conv-meta-short-002';
  const metaConvDir = path.join(mockBrainDir, metaConvId, '.system_generated', 'logs');
  fs.mkdirSync(metaConvDir, { recursive: true });
  const metaTranscriptPath = path.join(metaConvDir, 'transcript.jsonl');
  fs.writeFileSync(
    metaTranscriptPath,
    [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-05T10:00:00Z', content: '<USER_REQUEST>/okf-learn</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-05T10:00:02Z', content: 'Running okf-learn...' })
    ].join('\n') + '\n'
  );
  const futureTime = new Date(Date.now() + 60000);
  fs.utimesSync(metaTranscriptPath, futureTime, futureTime);

  const smartLatestOut = JSON.parse(
    execSync(`node "${scripts.learn}" --latest --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.strictEqual(
    smartLatestOut.conversation.conversationId,
    mockConvId,
    'okf-learn --latest must skip <6 step meta-conversations when a substantive coding session exists'
  );
  assert.ok(
    Array.isArray(smartLatestOut.skillLearningsQueue) && smartLatestOut.skillLearningsQueue.length === 1,
    'okf-learn must surface queued skill-learnings.jsonl notes in report'
  );
  assert.ok(
    smartLatestOut.recommendations.some(r => r.category === 'skill-backlog'),
    'okf-learn must synthesize a HIGH priority skill-backlog recommendation when skill-learnings.jsonl has entries'
  );

  const recentMultiOut = JSON.parse(
    execSync(`node "${scripts.learn}" --recent 2 --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.ok(
    Array.isArray(recentMultiOut.recentSessions) && recentMultiOut.recentSessions.length >= 1 && recentMultiOut.recentSessions[0].conversationId === mockConvId,
    'okf-learn --recent must aggregate substantive recent sessions'
  );

  execSync(`node "${scripts.learn}" --clear-notes`, { cwd: queryPerfWorkspace, env: learnEnv });
  assert.strictEqual(fs.readFileSync(customLearningsPath, 'utf8').trim(), '', 'okf-learn --clear-notes must empty skill-learnings.jsonl');

  // Test direct concept file querying (--file docs/okf/z_frontend/z_admin_panel.md) and space-separated multi-arg --file / --search
  const directConceptQueryOut = execSync(`node "${scripts.query}" --file docs/okf/z_frontend/z_admin_panel.md`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    directConceptQueryOut.includes('[Concept: Primary Admin Panel Module]'),
    'okf-query --file on a concept markdown path must return the concept itself at Tier 1A primary'
  );
  const multiSpaceFileQueryOut = execSync(`node "${scripts.query}" --file admin_panel.js src/routes/settings_route.js`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    multiSpaceFileQueryOut.includes('[Concept: Primary Admin Panel Module]') &&
      multiSpaceFileQueryOut.includes('[Concept: Oversized Spec]'),
    'okf-query --file must accept space-separated multiple file paths'
  );
  const unquotedSearchOut = execSync(`node "${scripts.query}" --search Primary Admin Panel`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    unquotedSearchOut.includes('[Concept: Primary Admin Panel Module]'),
    'okf-query --search must accept unquoted multi-word search queries'
  );

  // Test okf-maintain frontier exclusion of .bin, .rdb, scratch/, and hashed assets, plus auto-healing of stale hashed asset bindings
  fs.mkdirSync(path.join(queryPerfWorkspace, 'scratch'), { recursive: true });
  fs.writeFileSync(path.join(queryPerfWorkspace, 'scratch', 'tmp_probe.js'), '// scratch\n');
  fs.writeFileSync(path.join(queryPerfWorkspace, 'dump_nvs.bin'), 'binary');
  fs.writeFileSync(path.join(queryPerfWorkspace, 'dump.rdb'), 'redis');
  fs.mkdirSync(path.join(queryPerfWorkspace, 'public', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(queryPerfWorkspace, 'public', 'assets', 'index-BG1gssc5.js'), 'console.log(1);\n');
  // Bind an old hashed asset name (index-DdRhUgrL.js) into z_admin_panel.md sources: and verify maintain auto-heals it to index-BG1gssc5.js
  const adminConceptPath = path.join(queryPerfBundle, 'z_frontend', 'z_admin_panel.md');
  const adminConceptRaw = fs.readFileSync(adminConceptPath, 'utf8');
  fs.writeFileSync(
    adminConceptPath,
    adminConceptRaw.replace('sources:\n', 'sources:\n  - public/assets/index-DdRhUgrL.js\n')
  );
  execSync(`node "${scripts.maintain}"`, { cwd: queryPerfWorkspace, env: learnEnv });
  const healedAdminConcept = fs.readFileSync(adminConceptPath, 'utf8');
  assert.ok(
    healedAdminConcept.includes('public/assets/index-BG1gssc5.js') && !healedAdminConcept.includes('index-DdRhUgrL.js'),
    'okf-maintain must auto-heal stale hashed build asset bindings in sources: when a replacement hashed bundle exists'
  );
  const updatedIndexMd = fs.readFileSync(path.join(queryPerfBundle, 'index.md'), 'utf8');
  assert.ok(
    !updatedIndexMd.includes('dump_nvs.bin') &&
      !updatedIndexMd.includes('dump.rdb') &&
      !updatedIndexMd.includes('scratch/tmp_probe.js') &&
      !updatedIndexMd.includes('index-BG1gssc5.js'),
    'okf-maintain frontier must exclude .bin, .rdb, scratch/, and content-hashed build assets'
  );

  // 19f. Test Claude Code transcript parsing (F1), userCorrections false-positive filtering (F2),
  //      same-commit co-modification & concept-to-concept drift (F3 & F4), curated frontier surgery (F5),
  //      and frontier delta logging/reporting (F6 & F7).
  const claudeProjectsDir = path.join(mockBrainDir, 'projects', 'home-user-webapp');
  fs.mkdirSync(claudeProjectsDir, { recursive: true });
  const claudeSessionId = '00000000-0000-4000-8000-000000000001';
  const claudeTranscriptPath = path.join(claudeProjectsDir, `${claudeSessionId}.jsonl`);
  const claudeLines = [
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T10:00:00Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: '<command-message>okf-learn</command-message>\n<command-name>/okf-learn</command-name>'
      }
    }),
    // Injected skill body with isMeta: true and "Base directory for this skill:" containing trigger words
    JSON.stringify({
      type: 'user',
      isMeta: true,
      timestamp: '2026-11-06T10:00:01Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: "Base directory for this skill: /home/user/.claude/skills/okf-learn\nDon't do the wrong thing; if not working or still broken, use this instead."
          }
        ]
      }
    }),
    // User message with pasted terminal output containing trigger words, plus a real human sentence
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T10:01:00Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: 'Here is the log:\n<pasted_content>\nError: wrong token, still broken, not working, instead use v2\n</pasted_content>\n```text\nno, wrong output\n```\nPlease inspect the deployment script.'
      }
    }),
    // Genuine human correction turn
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T10:02:00Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: 'No, use the provisioning playbook instead of hardcoding the host.'
      }
    }),
    // Assistant message split across 3 JSONL records with the SAME message.id and usage (must deduplicate tokens!)
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-06T10:02:10Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        id: 'msg_claude_01',
        role: 'assistant',
        usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 500, output_tokens: 40 },
        content: [{ type: 'thinking', thinking: 'Checking OKF gates...' }]
      }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-06T10:02:12Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        id: 'msg_claude_01',
        role: 'assistant',
        usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 500, output_tokens: 40 },
        content: [
          {
            type: 'tool_use',
            id: 'toolu_bash_1',
            name: 'Bash',
            input: {
              command: 'node okf-lint/scripts/lint.js --drift && node okf-query/scripts/query.js --file webapp/cli.py && node okf-maintain/scripts/maintain.js'
            }
          }
        ]
      }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-06T10:02:15Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        id: 'msg_claude_01',
        role: 'assistant',
        usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 500, output_tokens: 40 },
        content: [{ type: 'text', text: 'OKF Check: cited okf/playbooks/webapp-cli.md.' }]
      }
    }),
    // Tool result with a query miss
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T10:06:00Z',
      cwd: '/home/user/projects/webapp',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_bash_1',
            is_error: false,
            content: 'No matching OKF concepts found for file: webapp/unmapped.py\n'
          }
        ]
      }
    })
  ];
  fs.writeFileSync(claudeTranscriptPath, claudeLines.join('\n') + '\n', 'utf8');

  const claudeEvalReport = JSON.parse(
    execSync(`node "${scripts.learn}" --conversation ${claudeSessionId} --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.equal(claudeEvalReport.conversation.found, true, 'F1: Claude Code transcript must be discovered and parsed');
  assert.equal(claudeEvalReport.conversation.transcriptFormat, 'claude-code', 'F1: transcriptFormat must be claude-code');
  assert.equal(claudeEvalReport.conversation.inferredWorkspace, '/home/user/projects/webapp', 'F1: cwd must populate inferredWorkspace');
  assert.equal(claudeEvalReport.conversation.gateCompliance.scorePercent, 100, 'F1: all 4 OKF gates must be detected from Claude Code Bash & text blocks');
  assert.equal(claudeEvalReport.conversation.tokens.inputTokens, 150, 'F1: assistant usage must be deduplicated by message.id (100 + 50)');
  assert.equal(claudeEvalReport.conversation.tokens.cacheReadTokens, 500, 'F1: cache_read_input_tokens must be deduplicated by message.id');
  assert.equal(claudeEvalReport.conversation.friction.queryMisses.length, 1, 'F1: tool_result query miss must be extracted');
  assert.equal(claudeEvalReport.conversation.friction.queryMisses[0].missedTarget, 'webapp/unmapped.py');
  assert.equal(
    claudeEvalReport.learningSignals.userCorrections.length,
    1,
    'F2: userCorrections must ignore isMeta skill injection, <pasted_content>, and fenced code blocks, keeping only the 1 real correction'
  );
  assert.ok(
    claudeEvalReport.learningSignals.userCorrections[0].excerpt.includes('provisioning playbook'),
    'F2: genuine user correction must be captured'
  );

  // Missing transcript must populate conversation.warning
  const missingConvReport = JSON.parse(
    execSync(`node "${scripts.learn}" --conversation non-existent-session-id --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.ok(
    missingConvReport.conversation.warning && missingConvReport.conversation.warning.includes('Transcript file not found'),
    'F1: missing transcript must emit an explicit warning instead of silent failure'
  );

  // F4: Concept-to-concept source dependency (A lists B in sources:) must sync in a SINGLE maintain.js run with 0 lint warnings
  const conceptBPath = path.join(queryPerfBundle, 'z_frontend', 'remote_provisioning.md');
  const conceptAPath = path.join(queryPerfBundle, 'z_frontend', 'webapp_cli.md');
  const oldConceptTime = '2026-01-01T00:00:00.000Z';
  fs.writeFileSync(
    conceptBPath,
    `---\ntype: Playbook\ntitle: Remote Provisioning\ngenerated:\n  by: Claude/4.6\n  at: ${oldConceptTime}\nsources:\n  - admin_panel.js\n---\nProvisioning steps.\n`
  );
  fs.writeFileSync(
    conceptAPath,
    `---\ntype: Playbook\ntitle: WebApp CLI\ngenerated:\n  by: Claude/4.6\n  at: ${oldConceptTime}\nsources:\n  - z_frontend/remote_provisioning.md\n  - admin_panel.js\n---\nCLI playbook referencing [Remote Provisioning](/z_frontend/remote_provisioning.md).\n`
  );
  const singleSyncOut = JSON.parse(
    execSync(`node "${scripts.maintain}" --json`, { cwd: queryPerfWorkspace, env: learnEnv }).toString()
  );
  assert.equal(singleSyncOut.lintPassed, true, 'F4: single maintain.js run must pass lint verification when concept A lists concept B as a source');
  const postConceptSourceLint = JSON.parse(
    execSync(`node "${scripts.lint}" --drift --json`, { cwd: queryPerfWorkspace, env: learnEnv }).toString()
  );
  assert.equal(postConceptSourceLint.driftCount, 0, 'F4: 0 drift warnings immediately after a single maintain.js run on concept-to-concept sources');

  // F5, F6 & F7: Curated ## Not yet specified preservation + delta logging (+1 new, -0 removed, N already listed)
  const f5Sandbox = fs.mkdtempSync(path.join(tempDir, 'f5-curated-frontier-'));
  execSync('git init', { cwd: f5Sandbox, stdio: 'ignore' });
  execSync('git config user.name "Test Bot"', { cwd: f5Sandbox, stdio: 'ignore' });
  execSync('git config user.email "bot@test.com"', { cwd: f5Sandbox, stdio: 'ignore' });
  const f5Bundle = path.join(f5Sandbox, 'okf');
  fs.mkdirSync(path.join(f5Bundle, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(f5Sandbox, 'CLAUDE.md'), `# Steering\n\n## Knowledge Bundle / OKF\n<!-- okf-steering-version: ${STEERING_VERSION} -->\n`);
  fs.writeFileSync(path.join(f5Sandbox, 'app.py'), 'print("documented")\n');
  fs.writeFileSync(path.join(f5Sandbox, 'secret_helper.py'), 'print("secret")\n');
  fs.writeFileSync(path.join(f5Sandbox, 'legacy_tool.py'), 'print("legacy")\n');
  fs.writeFileSync(
    path.join(f5Bundle, 'concepts', 'core.md'),
    `---\ntype: Subsystem\ntitle: Core App\nresource: app.py\ngenerated:\n  by: Claude/4.6\n  at: ${new Date().toISOString()}\n---\nCore app.\n`
  );
  fs.writeFileSync(path.join(f5Bundle, 'log.md'), '# Change Log\n');

  const curatedSectionHeader = [
    '---',
    'okf_version: 0.2',
    '---',
    '',
    '# Index',
    '',
    '## Concepts',
    '- [Core App](/concepts/core.md)',
    '',
    '## Not yet specified',
    '- `secret_helper.py` — **Security Warning:** contains live provisioning credentials;',
    '  never commit raw `.env` dumps or expose this helper over HTTP.',
    '',
    '### Not worth documenting',
    'The one-off script `legacy_tool.py` is a deprecated migration scratchpad and does not warrant a concept.'
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(f5Bundle, 'index.md'), curatedSectionHeader, 'utf8');

  // Introduce 1 new undocumented file
  fs.writeFileSync(path.join(f5Sandbox, 'new_worker.py'), 'print("new frontier file")\n');

  const f5MaintainJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --json`, { cwd: f5Sandbox, env: learnEnv }).toString()
  );
  assert.equal(f5MaintainJson.indexFrontierUpdated, true, 'F5: maintain must update index.md for the 1 new file');
  assert.deepStrictEqual(
    f5MaintainJson.frontierDelta,
    { updated: true, added: 1, removed: 0, alreadyListed: 2 },
    'F6/F7: frontierDelta must report +1 added, -0 removed, 2 already listed'
  );
  const f5IndexAfter = fs.readFileSync(path.join(f5Bundle, 'index.md'), 'utf8');
  assert.ok(
    f5IndexAfter.includes(
      '- `secret_helper.py` — **Security Warning:** contains live provisioning credentials;\n  never commit raw `.env` dumps or expose this helper over HTTP.'
    ),
    'F5: curated multi-line bullet with security warning must be preserved byte-for-byte'
  );
  assert.ok(
    f5IndexAfter.includes(
      '### Not worth documenting\nThe one-off script `legacy_tool.py` is a deprecated migration scratchpad and does not warrant a concept.'
    ),
    'F5: curated Not worth documenting paragraph must be preserved byte-for-byte'
  );
  assert.ok(
    f5IndexAfter.includes('- `new_worker.py` — Undocumented codebase file.'),
    'F5: new_worker.py must be appended as a single managed bullet'
  );
  assert.ok(
    !f5IndexAfter.includes('okf/') && !f5IndexAfter.includes('CLAUDE.md'),
    'F5: okf/ bundle files and CLAUDE.md steering file must never be listed in ## Not yet specified'
  );
  const f5LogAfter = fs.readFileSync(path.join(f5Bundle, 'log.md'), 'utf8');
  assert.ok(
    f5LogAfter.includes('(+1 new, -0 removed, 2 already listed'),
    'F6: log.md must record the exact (+1 new, -0 removed, 2 already listed) frontier delta'
  );

  // 19g. Test chronological log.md ordering ("Newest entries at the bottom"), attribute-bearing closing tags
  //      (</pasted_content id="ecdd">), compaction summary filtering, flat-bundle citations/reads, search miss
  //      recommendations, and >6 step /okf-learn meta-session skipping.
  const chronoLogPath = path.join(f5Bundle, 'log.md');
  const todayIsoDate = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    chronoLogPath,
    [
      '# Log',
      '',
      'Newest entries at the bottom.',
      '',
      '## 2026-08-06',
      '',
      '- Initial bundle bootstrap.',
      '',
      `## ${todayIsoDate}`,
      '',
      '- Manual entry added earlier today.'
    ].join('\n') + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(f5Sandbox, 'second_worker.py'), 'print("second")\n');
  execSync(`node "${scripts.maintain}"`, { cwd: f5Sandbox, env: learnEnv, stdio: 'ignore' });
  const chronoLogAfter = fs.readFileSync(chronoLogPath, 'utf8');
  const manualIdx = chronoLogAfter.indexOf('- Manual entry added earlier today.');
  const syncIdx = chronoLogAfter.indexOf('- `okf-maintain`:');
  assert.ok(
    manualIdx !== -1 && syncIdx > manualIdx,
    'Chronological log.md must append new maintain entries at the bottom of today\'s section after earlier entries'
  );

  const searchMissOut = execSync(`node "${scripts.query}" --search non_existent_xyz_topic_999`, {
    cwd: f5Sandbox,
    env: { ...learnEnv, OKF_DISABLE_TELEMETRY: '1' }
  }).toString();
  assert.ok(
    searchMissOut.includes('No matching OKF concepts found for search: non_existent_xyz_topic_999'),
    'okf-query --search miss must include the searched query string'
  );

  // Create a 10-step /okf-learn meta-session newer than everything else and verify --latest still skips it
  const longMetaConvId = 'conv-meta-long-003';
  const longMetaDir = path.join(mockBrainDir, longMetaConvId, '.system_generated', 'logs');
  fs.mkdirSync(longMetaDir, { recursive: true });
  const longMetaTranscript = path.join(longMetaDir, 'transcript.jsonl');
  const longMetaSteps = [
    { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-06T12:00:00Z', content: '<USER_REQUEST>\n/okf-learn\n</USER_REQUEST>' }
  ];
  for (let s = 1; s <= 9; s++) {
    longMetaSteps.push({ step_index: s, type: 'GENERIC', status: 'DONE', created_at: '2026-11-06T12:01:00Z', content: 'step ' + s });
  }
  fs.writeFileSync(longMetaTranscript, longMetaSteps.map(s => JSON.stringify(s)).join('\n') + '\n');
  const futureTime2 = new Date(Date.now() + 120000);
  fs.utimesSync(longMetaTranscript, futureTime2, futureTime2);

  // Update claudeSessionId with compaction summary, </pasted_content id="ecdd">, flat okf/<slug>.md citation, and search miss
  const claudeLines2 = [
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T11:00:00Z',
      cwd: '/home/user/projects/flatbundle',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\nNo, instead of wrong behavior this should be ignored.'
      }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T11:01:00Z',
      cwd: '/home/user/projects/flatbundle',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: 'Document vendor response:\n<pasted_content id="ecdd">\nThe address device number should be 00 01, not 09. Instead of wrong mode.\n</pasted_content id="ecdd">'
      }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-06T11:02:00Z',
      cwd: '/home/user/projects/flatbundle',
      sessionId: claudeSessionId,
      message: {
        id: 'msg_flat_01',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_flat_1',
            name: 'Bash',
            input: {
              command: 'node okf-lint/scripts/lint.js --drift && cat okf/system-architecture.md && node okf-maintain/scripts/maintain.js'
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_flat_2',
            name: 'Bash',
            input: {
              command: 'node okf-query/scripts/query.js --search "noise lab pull-up"'
            }
          },
          {
            type: 'text',
            text: 'Updated [System Architecture](okf/system-architecture.md).'
          }
        ]
      }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-06T11:03:00Z',
      cwd: '/home/user/projects/flatbundle',
      sessionId: claudeSessionId,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_flat_2',
            is_error: false,
            content: 'No matching OKF concepts found.\n'
          }
        ]
      }
    }),
    JSON.stringify({ type: 'system', timestamp: '2026-11-06T11:03:01Z' }),
    JSON.stringify({ type: 'system', timestamp: '2026-11-06T11:03:02Z' })
  ];
  fs.writeFileSync(claudeTranscriptPath, claudeLines2.join('\n') + '\n', 'utf8');
  fs.utimesSync(claudeTranscriptPath, new Date(Date.now() + 90000), new Date(Date.now() + 90000));

  const latestSkipLongMeta = JSON.parse(
    execSync(`node "${scripts.learn}" --latest --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: { ...learnEnv, OKF_TELEMETRY_PATH: path.join(tempDir, 'empty-tel.jsonl') }
    }).toString()
  );
  assert.equal(
    latestSkipLongMeta.conversation.conversationId,
    claudeSessionId,
    'okf-learn --latest must skip >6 step single-turn /okf-learn meta-sessions'
  );
  assert.equal(
    latestSkipLongMeta.conversation.gateCompliance.scorePercent,
    100,
    'Flat okf/<slug>.md citation and cat okf/<slug>.md pre-work read must achieve 100% gate compliance'
  );
  assert.equal(
    latestSkipLongMeta.learningSignals.userCorrections.length,
    0,
    'Compaction summary and </pasted_content id="ecdd"> must not trigger false-positive userCorrections'
  );
  assert.equal(
    latestSkipLongMeta.conversation.friction.queryMisses[0].missedTarget,
    'noise lab pull-up',
    'Legacy search miss must extract --search query from originating command'
  );
  assert.ok(
    latestSkipLongMeta.recommendations.some(r => r.category === 'search-coverage') &&
      !latestSkipLongMeta.recommendations.some(r => r.category === 'concept-coverage'),
    'Search query miss must emit search-coverage recommendation instead of --bind file recommendation'
  );

  // 19h. Test okf-query --search --full 32KB multi-concept cap, git/gh PR slowCommands exclusion,
  //      first-person non-corrective "I don't have it" filtering, and read-only session preCompletionMaintain gate scoring.
  const fullSearchHeavyOut = execSync(`node "${scripts.query}" --search "Spec" --full`, {
    cwd: queryPerfWorkspace,
    env: { ...learnEnv, OKF_DISABLE_TELEMETRY: '1' }
  }).toString();
  assert.ok(
    Buffer.byteLength(fullSearchHeavyOut, 'utf8') < 40000,
    'okf-query --search with --full across multiple matching concepts must cap cumulative output below 40KB to prevent context bloat'
  );
  assert.ok(
    fullSearchHeavyOut.includes('Omitted full body to stay within cumulative context budget'),
    'okf-query --search --full must omit trailing concept bodies once the 32KB cumulative budget is reached'
  );

  const readOnlyConvId = '00000000-0000-4000-8000-000000000002';
  const readOnlyDir = path.join(mockBrainDir, readOnlyConvId, '.system_generated', 'logs');
  fs.mkdirSync(readOnlyDir, { recursive: true });
  const readOnlySteps = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-11-06T14:00:00Z',
      content: '<USER_REQUEST>1 gateway.example.com:24463\n2 cannot provide the log\n3 i don\'t have it</USER_REQUEST>'
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-11-06T14:00:05Z',
      content: 'OKF Check: cited docs/okf/z_frontend/z_admin_panel.md.',
      tool_calls: [
        {
          name: 'run_command',
          args: {
            CommandLine: 'node okf-lint/scripts/lint.js --drift; node okf-query/scripts/query.js --file admin_panel.js'
          }
        }
      ]
    },
    {
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-11-06T14:00:10Z',
      content: 'Tool is running as a background task\nTask Description: git checkout -b docs/okf-maintain-playbook; git commit -m "docs: add playbook via okf-wayfinder"; git push -u origin HEAD; gh pr create --title "docs" --body "ok"; gh pr merge --rebase --delete-branch; node okf-lint/scripts/lint.js --drift'
    },
    { step_index: 3, type: 'GENERIC', status: 'DONE', created_at: '2026-11-06T14:00:15Z', content: 'done 1' },
    { step_index: 4, type: 'GENERIC', status: 'DONE', created_at: '2026-11-06T14:00:20Z', content: 'done 2' },
    { step_index: 5, type: 'GENERIC', status: 'DONE', created_at: '2026-11-06T14:00:25Z', content: 'done 3' }
  ];
  fs.writeFileSync(path.join(readOnlyDir, 'transcript.jsonl'), readOnlySteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');

  const readOnlyReport = JSON.parse(
    execSync(`node "${scripts.learn}" ${readOnlyConvId} --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: { ...learnEnv, OKF_TELEMETRY_PATH: path.join(tempDir, 'empty-tel.jsonl') }
    }).toString()
  );
  assert.equal(
    readOnlyReport.conversation.friction.slowCommands.length,
    0,
    'Git push / gh pr workflow commands and branch names mentioning okf-maintain must not trigger slowCommands'
  );
  assert.equal(
    readOnlyReport.learningSignals.userCorrections.length,
    0,
    'First-person factual statement "i don\'t have it" must not trigger false-positive userCorrections'
  );
  assert.equal(
    readOnlyReport.conversation.gateCompliance.preCompletionMaintain,
    true,
    'Read-only session with zero file edits must satisfy preCompletionMaintain gate'
  );
  assert.equal(
    readOnlyReport.conversation.gateCompliance.scorePercent,
    100,
    'Read-only session that ran lint --drift, query, and cited concepts must score 100%'
  );

  // Test okf-learn --reset session history watermark & continued-session post-reset slicing
  const resetOut = JSON.parse(
    execSync(`node "${scripts.learn}" --reset --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.ok(resetOut.resetAt && fs.existsSync(resetOut.statePath), 'okf-learn --reset must write resetAt watermark to learn-state.json');

  // Continued session: steps 0..2 occurred BEFORE resetAt (with a query miss and userCorrection),
  // and steps 3..8 occurred AFTER resetAt (clean, 0 misses, 0 corrections).
  const resetMs = new Date(resetOut.resetAt).getTime();
  const preIso = new Date(resetMs - 60000).toISOString();
  const postIso = new Date(resetMs + 5000).toISOString();
  const continuedConvId = '00000000-0000-4000-8000-000000000003';
  const continuedDir = path.join(mockBrainDir, continuedConvId, '.system_generated', 'logs');
  fs.mkdirSync(continuedDir, { recursive: true });
  const continuedTranscript = path.join(continuedDir, 'transcript.jsonl');
  const continuedSteps = [
    { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: preIso, content: '<USER_REQUEST>No, wrong old turn before reset</USER_REQUEST>' },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: preIso,
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift' } }]
    },
    { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: preIso, content: 'No matching OKF concepts found for file: old_pre_reset.js' },
    { step_index: 3, type: 'USER_INPUT', status: 'DONE', created_at: postIso, content: '<USER_REQUEST>How does the admin panel work?</USER_REQUEST>' },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: postIso,
      content: 'OKF Check: cited docs/okf/z_frontend/z_admin_panel.md.',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'node okf-query/scripts/query.js --file admin_panel.js' } }]
    },
    { step_index: 5, type: 'GENERIC', status: 'DONE', created_at: postIso, content: '=== OKF CONTEXT BLOCK (1 concept(s) found) ===' },
    { step_index: 6, type: 'GENERIC', status: 'DONE', created_at: postIso, content: 'post step 6' },
    { step_index: 7, type: 'GENERIC', status: 'DONE', created_at: postIso, content: 'post step 7' },
    { step_index: 8, type: 'GENERIC', status: 'DONE', created_at: postIso, content: 'post step 8' }
  ];
  fs.writeFileSync(continuedTranscript, continuedSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const postDate = new Date(resetMs + 10000);
  fs.utimesSync(continuedTranscript, postDate, postDate);
  // Ensure older sessions in mockBrainDir have mtime before resetMs
  const oldDate = new Date(resetMs - 120000);
  fs.utimesSync(path.join(readOnlyDir, 'transcript.jsonl'), oldDate, oldDate);
  fs.utimesSync(claudeTranscriptPath, oldDate, oldDate);
  fs.utimesSync(longMetaTranscript, oldDate, oldDate);

  const postResetLatest = JSON.parse(
    execSync(`node "${scripts.learn}" --latest --recent 5 --brain-dir "${mockBrainDir}" --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.equal(
    postResetLatest.conversation.conversationId,
    continuedConvId,
    'After --reset, --latest must select the continued session modified after resetAt'
  );
  assert.equal(
    postResetLatest.conversation.stepCount,
    6,
    'Continued session must slice out pre-reset steps and count only the 6 post-reset steps'
  );
  assert.equal(
    postResetLatest.conversation.friction.queryMisses.length,
    0,
    'Pre-reset queryMisses in a continued session must be ignored after --reset'
  );
  assert.equal(
    postResetLatest.learningSignals.userCorrections.length,
    0,
    'Pre-reset userCorrections in a continued session must be ignored after --reset'
  );
  assert.equal(
    postResetLatest.conversation.gateCompliance.scorePercent,
    100,
    'Continued session must inherit pre-reset sessionStartLint and score 100% on clean post-reset turns'
  );
  assert.equal(
    postResetLatest.recentSessions.length,
    1,
    'After --reset, --recent must exclude older transcripts modified before resetAt'
  );

  // 22i. Concept Verification (--verify), stale_after renewal (--stale-after, --all-stale, --clear-stale), and --prune delegation on maintain.js
  const verifyTargetConcept = path.join(queryPerfBundle, 'z_frontend', 'z_admin_panel.md');
  // Set an expired stale_after on z_admin_panel.md
  const preVerifyContent = fs.readFileSync(verifyTargetConcept, 'utf8').replace(
    /^---\r?\n/,
    '---\nstale_after: 2020-01-01T00:00:00Z\n'
  );
  fs.writeFileSync(verifyTargetConcept, preVerifyContent, 'utf8');

  // Verify maintain.js --prune --check --stale detects the expired concept
  let pruneDelegateDetected = false;
  try {
    execSync(`node "${scripts.maintain}" --prune --check --stale --json`, { cwd: queryPerfWorkspace, stdio: 'pipe' });
  } catch (err) {
    const pJson = JSON.parse(err.stdout.toString());
    pruneDelegateDetected = pJson.candidates.some(c => c.relPath.includes('z_admin_panel.md'));
  }
  assert.equal(pruneDelegateDetected, true, 'maintain.js --prune --check --stale must detect expired z_admin_panel.md');

  // Run maintain.js --verify --all-stale --by human:alice (auto-renews expired stale_after by +90d and stamps verified)
  const verifyAllStaleJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --verify --all-stale --by human:alice --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.equal(verifyAllStaleJson.success, true, 'maintain.js --verify --all-stale must succeed');
  assert.equal(verifyAllStaleJson.verifiedCount, 1, 'maintain.js --verify --all-stale must verify the 1 expired concept');
  assert.equal(verifyAllStaleJson.results[0].trustTier, 'human-reviewed', 'human:alice verification must elevate Trust Tier to human-reviewed');
  assert.ok(
    verifyAllStaleJson.results[0].staleAfter.includes('+90d auto-renewed'),
    'Verifying an expired concept without --stale-after must auto-renew stale_after by +90d'
  );

  // Querying z_admin_panel.md now shows Trust Tier: human-reviewed
  const verifiedQueryOut = execSync(`node "${scripts.query}" --file admin_panel.js`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    verifiedQueryOut.includes('Trust Tier:  human-reviewed'),
    `Verified concept must display Trust Tier: human-reviewed in okf-query output, got:\n${verifiedQueryOut}`
  );

  // Test explicit --stale-after 2028-06-01 and --clear-stale
  const explicitStaleJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --verify z_frontend/z_admin_panel.md --by process:ci-bot --stale-after 2028-06-01 --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.equal(explicitStaleJson.results[0].staleAfter, '2028-06-01T00:00:00Z', 'Explicit YYYY-MM-DD --stale-after must set UTC ISO timestamp');
  const postExplicitFm = maintainMod.parseFrontmatter(fs.readFileSync(verifyTargetConcept, 'utf8'));
  assert.equal(postExplicitFm.verified.length, 2, 'Multiple verifiers (human:alice and process:ci-bot) must both be preserved in verified[]');

  const clearStaleJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --verify z_admin_panel.md --clear-stale --json`, {
      cwd: queryPerfWorkspace,
      env: learnEnv
    }).toString()
  );
  assert.equal(clearStaleJson.results[0].staleAfter, 'cleared', '--clear-stale must remove stale_after from frontmatter');
  const postClearFm = maintainMod.parseFrontmatter(fs.readFileSync(verifyTargetConcept, 'utf8'));
  assert.equal(postClearFm.stale_after, undefined, 'stale_after key must be absent after --clear-stale');

  // 19k. Test subsystem-scoped relatedConcepts in wayfinder_taxonomy.js --inspect and hashed asset frontier exclusion
  fs.mkdirSync(path.join(queryPerfWorkspace, 'src', 'services'), { recursive: true });
  fs.mkdirSync(path.join(queryPerfWorkspace, 'src', 'unrelated'), { recursive: true });
  fs.mkdirSync(path.join(queryPerfWorkspace, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(queryPerfWorkspace, 'assets', 'index-a1b2c3d4.js'), 'console.log("hashed");\n');
  fs.writeFileSync(path.join(queryPerfWorkspace, 'dump.rdb'), 'redis-dump');
  fs.writeFileSync(path.join(queryPerfWorkspace, 'src', 'services', 'svc_peer.js'), 'module.exports = {};\n');
  fs.writeFileSync(
    path.join(queryPerfWorkspace, 'src', 'services', 'svc_target.js'),
    "const route = require('../routes/settings_route.js');\nexport function sendNotice() { return route; }\n"
  );
  fs.writeFileSync(path.join(queryPerfWorkspace, 'src', 'unrelated', 'other_mod.js'), 'module.exports = {};\n');
  fs.writeFileSync(
    path.join(queryPerfBundle, 'specs', 'svc_peer_concept.md'),
    `---\ntype: Module\ntitle: Service Peer Concept\nresource: src/services/svc_peer.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Service Peer\n`
  );
  fs.writeFileSync(
    path.join(queryPerfBundle, 'specs', 'unrelated_src_concept.md'),
    `---\ntype: Module\ntitle: Unrelated Src Concept\nresource: src/unrelated/other_mod.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Unrelated\n`
  );

  const wfCompactTax = JSON.parse(
    execSync(`node "${scripts.taxonomy}"`, { cwd: queryPerfWorkspace }).toString()
  );
  assert.ok(
    !wfCompactTax.frontier.some(f => f.path.includes('index-a1b2c3d4.js') || f.path.includes('dump.rdb')),
    'wayfinder_taxonomy.js must exclude hashed build assets and .rdb binary dumps from frontier'
  );
  assert.equal(
    wfCompactTax.frontier[0].absolutePath,
    undefined,
    'Default wayfinder_taxonomy.js output must omit redundant absolutePath on frontier items'
  );

  const svcInspect = JSON.parse(
    execSync(`node "${scripts.taxonomy}" --inspect src/services/svc_target.js`, { cwd: queryPerfWorkspace }).toString()
  );
  assert.equal(svcInspect.success, true, '--inspect on src/services/svc_target.js must succeed');
  assert.ok(
    svcInspect.relatedConcepts[0] && svcInspect.relatedConcepts[0].reason.startsWith('Documents imported dependency'),
    'wayfinder --inspect must rank imported dependency concepts ahead of shared-module concepts'
  );
  assert.ok(
    svcInspect.relatedConcepts.some(c => c.title === 'Service Peer Concept' && c.reason === 'Shares enclosing module (src/services/)'),
    'wayfinder --inspect must scope generic src/ container to 2-segment subsystem (src/services/)'
  );
  assert.ok(
    !svcInspect.relatedConcepts.some(c => c.title === 'Unrelated Src Concept'),
    'wayfinder --inspect must not match unrelated concepts in sibling src/ subdirectories'
  );

  // 19l. Test Sources: header display, missing-file fallback notice, concept .md basename fallback in okf-query,
  //      and per-block contextBloat measurement across chained query.js calls in learn.js
  const fallbackNoteOut = execSync(`node "${scripts.query}" --file js/admin_panel.js`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    fallbackNoteOut.includes('Note: Queried path(s) not found on disk: js/admin_panel.js'),
    'okf-query must emit a missing-file note when a queried --file path does not exist on disk and resolves via fallback'
  );
  assert.ok(
    fallbackNoteOut.includes('Sources:     admin_panel.js'),
    'okf-query must print Sources: header line for concepts with secondary sources'
  );

  const mdBasenameOut = execSync(`node "${scripts.query}" --file z_admin_panel.md`, {
    cwd: queryPerfWorkspace,
    env: learnEnv
  }).toString();
  assert.ok(
    mdBasenameOut.includes('[Concept: Primary Admin Panel Module]'),
    'okf-query --file on a bare concept .md filename must resolve the concept via Tier 1C basename fallback'
  );

  const chainedBlocksStepOut = [
    '=== OKF CONTEXT BLOCK (1 concept(s) found) ===',
    'A'.repeat(22000),
    '========================================',
    '=== OKF CONTEXT BLOCK (1 concept(s) found) ===',
    'B'.repeat(22000),
    '========================================'
  ].join('\n');
  const chainedStepDir = path.join(mockBrainDir, readOnlyConvId, '.system_generated', 'steps', '99');
  fs.mkdirSync(chainedStepDir, { recursive: true });
  const chainedOutPath = path.join(chainedStepDir, 'output.txt');
  fs.writeFileSync(chainedOutPath, chainedBlocksStepOut, 'utf8');
  const chainedSteps = [
    ...readOnlySteps,
    {
      step_index: 99,
      type: 'TOOL_RESPONSE',
      status: 'DONE',
      created_at: '2026-11-06T14:05:00Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${chainedOutPath.replace(/\\/g, '/')}.`
    }
  ];
  const chainedTranscriptPath = path.join(readOnlyDir, 'transcript.jsonl');
  fs.writeFileSync(chainedTranscriptPath, chainedSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const learnMod = require(scripts.learn);
  const chainedEval = learnMod.analyzeSingleTranscript(chainedTranscriptPath, readOnlyConvId);
  assert.equal(
    chainedEval.conversation.friction.contextBloat.length,
    0,
    'Chained okf-query invocations where each individual OKF CONTEXT BLOCK is <= 40KB must not trigger false-positive contextBloat'
  );

  // 19m. Test positional bundle/sub-package path support in okf-lint, okf-maintain, and okf-prune
  const nestedBundleDir = path.join(tempDir, 'subpkg', 'okf');
  fs.mkdirSync(nestedBundleDir, { recursive: true });
  fs.writeFileSync(
    path.join(nestedBundleDir, 'index.md'),
    '---\nokf_version: "0.2"\n---\n# Nested Bundle\n\n## Concepts\n- [Nested](/nested-concept.md)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(nestedBundleDir, 'nested-concept.md'),
    `---\ntype: Concept\ntitle: Nested\ngenerated:\n  by: Antigravity/4.0\n  at: ${new Date().toISOString()}\n---\nBody\n`,
    'utf8'
  );
  const posLintBundleJson = JSON.parse(
    execSync(`node "${scripts.lint}" --drift subpkg/okf --json`, { cwd: tempDir, env: learnEnv }).toString()
  );
  assert.equal(posLintBundleJson.success, true, 'okf-lint must accept positional bundle path (subpkg/okf)');
  assert.equal(posLintBundleJson.errors.length, 0, 'okf-lint on positional subpkg/okf must report 0 errors');

  const posLintPkgJson = JSON.parse(
    execSync(`node "${scripts.lint}" --drift subpkg --json`, { cwd: tempDir, env: learnEnv }).toString()
  );
  assert.equal(posLintPkgJson.success, true, 'okf-lint must accept positional sub-package directory path (subpkg)');

  const posMaintainPkgJson = JSON.parse(
    execSync(`node "${scripts.maintain}" --check subpkg --json`, { cwd: tempDir, env: learnEnv }).toString()
  );
  assert.equal(posMaintainPkgJson.success, true, 'okf-maintain --check must accept positional sub-package directory path (subpkg)');

  const posPruneBundleJson = JSON.parse(
    execSync(`node "${scripts.prune}" --check subpkg/okf --json`, { cwd: tempDir, env: learnEnv }).toString()
  );
  assert.equal(posPruneBundleJson.success, true, 'okf-prune --check must accept positional bundle path (subpkg/okf)');
  assert.equal(posPruneBundleJson.candidates.length, 0, 'okf-prune --check on positional subpkg/okf must report 0 candidates');

  // 19n. Test install.sh divergent-branch auto-sync, non-interactive stdin default, and okf/ bundle disambiguation
  const bashCandidates = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']
    : ['/bin/bash', '/usr/bin/bash'];
  const bashBin = bashCandidates.find(p => fs.existsSync(p));
  if (bashBin) {
    const { execFileSync } = require('child_process');
    const simOriginRepo = path.join(tempDir, 'sim-origin-okf-skills');
    const simLocalClone = path.join(tempDir, 'sim-local-okf-skills');
    const simUnixHome = path.join(tempDir, 'sim-unix-home');
    fs.mkdirSync(simOriginRepo, { recursive: true });
    fs.mkdirSync(simUnixHome, { recursive: true });

    // Seed bare-like origin repository with current install.sh and all 7 skills
    execFileSync('git', ['init', '-b', 'main'], { cwd: simOriginRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'bot@test.com'], { cwd: simOriginRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Bot'], { cwd: simOriginRepo, stdio: 'ignore' });
    const repoRoot = path.resolve(__dirname, '../..');
    fs.copyFileSync(path.join(repoRoot, 'install.sh'), path.join(simOriginRepo, 'install.sh'));
    for (const sk of ['okf', 'okf-maintain', 'okf-visualize', 'okf-wayfinder', 'okf-lint', 'okf-query', 'okf-learn']) {
      fs.mkdirSync(path.join(simOriginRepo, sk), { recursive: true });
      fs.writeFileSync(path.join(simOriginRepo, sk, 'SKILL.md'), `---\nname: ${sk}\nversion: ${SUITE_VERSION}\n---\nFresh origin skill\n`, 'utf8');
    }
    execFileSync('git', ['add', '.'], { cwd: simOriginRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'initial main'], { cwd: simOriginRepo, stdio: 'ignore' });

    // Clone to simLocalClone, then create divergent history between origin/main and simLocalClone/main
    execFileSync('git', ['clone', simOriginRepo, simLocalClone], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'bot@test.com'], { cwd: simLocalClone, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Bot'], { cwd: simLocalClone, stdio: 'ignore' });
    fs.writeFileSync(path.join(simLocalClone, 'okf', 'SKILL.md'), '---\nname: okf\nversion: 1.7.0\n---\nDiverged old local commit\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: simLocalClone, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'local diverged commit'], { cwd: simLocalClone, stdio: 'ignore' });

    fs.writeFileSync(path.join(simOriginRepo, 'okf', 'SKILL.md'), `---\nname: okf\nversion: ${SUITE_VERSION}\n---\nRewritten upstream commit\n`, 'utf8');
    execFileSync('git', ['add', '.'], { cwd: simOriginRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '--amend', '-m', 'rewritten upstream main'], { cwd: simOriginRepo, stdio: 'ignore' });

    // Run install.sh with closed/non-interactive stdin (simulating piped execution & no --agent flag)
    const shOut = execFileSync(bashBin, ['./install.sh'], {
      cwd: simLocalClone,
      env: { ...process.env, HOME: simUnixHome, USERPROFILE: simUnixHome },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8'
    });
    assert.ok(shOut.includes('Operation complete!'), `install.sh must succeed on a divergent local clone with non-interactive stdin, got:\n${shOut}`);
    const installedOkfSkill = fs.readFileSync(path.join(simUnixHome, '.agents', 'skills', 'okf', 'SKILL.md'), 'utf8');
    assert.ok(
      installedOkfSkill.includes('Rewritten upstream commit'),
      'install.sh must auto-sync a clean divergent local clone to origin/main and install the latest upstream skills'
    );
  }

  // 19o. Test escaped Windows read_file OKF paths, Claude Code envelope/aborted-session filtering, and refined isUserCorrectionTurn
  const escapedWinConvId = '00000000-0000-4000-8000-000000000009';
  const escapedWinTranscript = path.join(tempDir, `${escapedWinConvId}.jsonl`);
  const escapedWinSteps = [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-09T10:00:00Z',
      content: '',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift' } }
      ]
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-09T10:05:00Z',
      content: '**OKF Citation:** [Commissioning Playbook](file:///workspace/webapp/okf/playbooks/commissioning.md)',
      tool_calls: [
        { name: 'read_file', args: { Path: '"\\workspace\\\\webapp\\\\okf\\\\playbooks\\\\commissioning.md"' } },
        { name: 'edit_file', args: { Path: '"\\workspace\\\\webapp\\\\src\\\\app.ts"' } },
        { name: 'run_command', args: { CommandLine: 'node okf-maintain/scripts/maintain.js' } }
      ]
    },
    {
      step_index: 3,
      type: 'USER_INPUT',
      created_at: '2026-11-09T10:06:00Z',
      content: "<USER_REQUEST>the portal buttons don't seem to be working</USER_REQUEST>"
    },
    {
      step_index: 4,
      type: 'USER_INPUT',
      created_at: '2026-11-09T10:07:00Z',
      content: '<USER_REQUEST>scheduled jobs were also not cleared on reset. why was it missed</USER_REQUEST>'
    }
  ];
  fs.writeFileSync(escapedWinTranscript, escapedWinSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const escapedEval = learnMod.analyzeSingleTranscript(escapedWinTranscript, escapedWinConvId, {
    resetAtMs: new Date('2026-11-09T10:02:00Z').getTime()
  });
  assert.equal(escapedEval.conversation.gateCompliance.preWorkQueries, 1, 'Escaped Windows backslash read_file on okf/ concept must count toward preWorkQueries');
  assert.equal(escapedEval.conversation.gateCompliance.scorePercent, 100, 'Mid-session slice with escaped read_file must achieve 100% gate score');
  assert.equal(escapedEval.userCorrections.length, 1, 'isUserCorrectionTurn must ignore "don\'t seem to" while capturing "why was it missed"');
  assert.ok(escapedEval.userCorrections[0].excerpt.includes('why was it missed'), 'isUserCorrectionTurn must capture "why was it missed" retrospective prompt');

  const abortedClaudeId = '00000000-0000-4000-8000-00000000000a';
  const abortedClaudeBrain = path.join(tempDir, 'aborted-claude-brain');
  fs.mkdirSync(abortedClaudeBrain, { recursive: true });
  const abortedClaudePath = path.join(abortedClaudeBrain, `${abortedClaudeId}.jsonl`);
  const abortedClaudeLines = [
    ...Array.from({ length: 8 }, (_, idx) => JSON.stringify({
      type: 'attachment',
      sessionId: abortedClaudeId,
      attachment: idx === 0
        ? { type: 'environment', snapshot: { workingDirectory: '/workspace/webapp' } }
        : { type: 'mode', index: idx }
    })),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-09T11:00:00Z',
      sessionId: abortedClaudeId,
      message: { role: 'user', content: 'where are images stored' }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-09T11:00:01Z',
      sessionId: abortedClaudeId,
      message: {
        id: 'msg_aborted_1',
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_aborted_1', name: 'Bash', input: { command: 'node okf-query/scripts/query.js --search images' } }]
      }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-09T11:00:02Z',
      sessionId: abortedClaudeId,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_aborted_1', is_error: true, content: "The user doesn't want to proceed with this tool use." }]
      }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-11-09T11:00:03Z',
      sessionId: abortedClaudeId,
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] }
    })
  ];
  fs.writeFileSync(abortedClaudePath, abortedClaudeLines.join('\n') + '\n', 'utf8');
  const abortedDirectEval = learnMod.analyzeSingleTranscript(abortedClaudePath, abortedClaudeId);
  assert.equal(abortedDirectEval.conversation.inferredWorkspace, '/workspace/webapp', 'Claude Code attachment.snapshot.workingDirectory must populate inferredWorkspace');
  assert.equal(abortedDirectEval.conversation.stepCount, 4, 'Claude Code stepCount must count only user/assistant records, not attachment envelope lines');
  assert.equal(abortedDirectEval.conversation.userTurnCount, 1, '[Request interrupted by user...] must not inflate userTurnCount');
  assert.equal(abortedDirectEval.conversation.friction.toolErrors.total, 0, 'User-rejected tool prompt must not be counted as a tool error');

  // 19p. Test Antigravity subagent transcript filtering (0 USER_INPUT + SYSTEM_MESSAGE),
  //      "I don't just..." / "it should be something..." non-corrective filtering,
  //      and resolved queryMisses deduplication against current bundle coverage.
  const subagentConvId = '00000000-0000-4000-8000-00000000000b';
  const subagentDir = path.join(abortedClaudeBrain, subagentConvId, '.system_generated', 'logs');
  fs.mkdirSync(subagentDir, { recursive: true });
  const subagentTranscriptPath = path.join(subagentDir, 'transcript.jsonl');
  const subagentLines = [
    JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', source: 'SYSTEM', created_at: '2026-11-10T10:00:00Z', content: 'Delegated subagent task' }),
    ...Array.from({ length: 7 }, (_, idx) => JSON.stringify({
      step_index: idx + 1,
      type: idx % 2 === 0 ? 'PLANNER_RESPONSE' : 'GENERIC',
      source: 'MODEL',
      created_at: `2026-11-10T10:00:0${idx + 1}Z`,
      content: idx === 6 ? 'Completed subagent task.' : ''
    }))
  ];
  fs.writeFileSync(subagentTranscriptPath, subagentLines.join('\n') + '\n', 'utf8');
  const subagentDiscovered = learnMod.discoverTranscriptCandidates({ brainDir: abortedClaudeBrain });
  assert.ok(
    !subagentDiscovered.some(c => c.id === subagentConvId),
    'Antigravity subagent transcripts (0 USER_INPUT + SYSTEM_MESSAGE) must be excluded from candidate discovery'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('For 25 years, I don\'t just build devices; I architect integrated ecosystems.'),
    false,
    '"I don\'t just..." descriptive prose must not trigger false-positive userCorrections'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('Could you create a new version of the document. It should be something impactful.'),
    false,
    '"It should be something..." creation specification must not trigger false-positive userCorrections'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('Why when I just created the rule, when I test fire I don\'t hear the relay?'),
    true,
    '"Why when ... I don\'t hear..." bug report must still be captured by isUserCorrectionTurn'
  );

  // 19q. Test okf-query compound identifier/route search rescue & selective header rescue,
  //      root okf/ bundle conceptCitations detection, and okf-gitlog-v2 .md-only compact cache.
  const queryMod = require(scripts.query);
  const syntheticSearchConcepts = [
    {
      relativePath: 'subsystems/portal-header-ux.md',
      frontmatter: {
        type: 'Concept',
        title: 'Portal Header & Tenant Navigation',
        description: 'Tenant switching and navigation header controls',
        tags: ['ui', 'navigation'],
        sources: ['src/components/PortalHeader.tsx']
      },
      body: 'Supports tenant selection via GET /api/v1/tenants and scope persistence.'
    },
    {
      relativePath: 'subsystems/topology-canvas.md',
      frontmatter: {
        type: 'Concept',
        title: 'Topology Canvas Specification',
        description: 'Interactive TopologyCard canvas for facility layout',
        tags: ['ui', 'canvas'],
        sources: ['src/components/TopologyCard.tsx']
      },
      body: 'Renders facility pins and connection tethers.'
    },
    {
      relativePath: 'operations/audit-worker.md',
      frontmatter: {
        type: 'Concept',
        title: 'Audit Worker Service',
        description: 'Background audit queue processor',
        tags: ['worker', 'queue'],
        sources: ['src/workers/auditWorker.ts']
      },
      body: 'Drains queued events.'
    }
  ];
  const compoundRouteHits = queryMod.rankSearchMatches(syntheticSearchConcepts, 'switchTenant PortalHeader /api/tenants');
  assert.ok(
    compoundRouteHits.length > 0 && compoundRouteHits[0].concept.relativePath === 'subsystems/portal-header-ux.md',
    'rankSearchMatches must decompose camelCase identifiers and /api/... routes to rescue matching concepts'
  );
  const selectiveHeaderHits = queryMod.rankSearchMatches(
    syntheticSearchConcepts,
    'TopologyCard unindexedLocalVar anotherLocalHelper'
  );
  assert.ok(
    selectiveHeaderHits.length === 1 && selectiveHeaderHits[0].concept.relativePath === 'subsystems/topology-canvas.md',
    'rankSearchMatches must rescue selective structural-header identifier matches when companion local tokens are unindexed'
  );
  assert.equal(
    queryMod.rankSearchMatches(syntheticSearchConcepts, 'missingAlphaToken missingBetaToken').length,
    0,
    'rankSearchMatches must return 0 matches when no tokens or sub-tokens exist in bundle'
  );
  assert.equal(
    queryMod.rankSearchMatches(syntheticSearchConcepts, 'concept missingAlphaToken').length,
    0,
    'Generic OKF meta-words must not trigger false-positive single-token header rescue'
  );

  const flatOkfWs = path.join(tempDir, 'flat-okf-webapp');
  fs.mkdirSync(path.join(flatOkfWs, 'okf'), { recursive: true });
  fs.writeFileSync(path.join(flatOkfWs, 'okf', 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n', 'utf8');
  fs.writeFileSync(
    path.join(flatOkfWs, 'okf', 'power-distribution.md'),
    '---\ntype: Concept\ntitle: Power Distribution\ndescription: Board power rails\ngenerated:\n  by: Claude/4.0\n  at: 2026-11-11T00:00:00Z\n---\n# Overview\n24V input rail.\n',
    'utf8'
  );
  const flatHints = learnMod.collectWorkspaceConceptHints(flatOkfWs);
  assert.equal(
    learnMod.hasConceptCitation('Updated the power-distribution concept after checking the netlist.', flatHints),
    true,
    'hasConceptCitation must recognize workspace hyphenated concept slugs in flat okf/ bundles'
  );
  assert.equal(
    learnMod.hasConceptCitation('I set up the bundle in `okf/` and linked `power-distribution.md`.', flatHints),
    true,
    'hasConceptCitation must recognize backticked okf/ root and concept .md filenames'
  );
  assert.equal(
    learnMod.hasConceptCitation('Here is a proof of concept for caching.', flatHints),
    false,
    'Generic English "proof of concept" must not trigger false-positive conceptCitations'
  );
  const flatClaudeId = '00000000-0000-4000-8000-00000000000c';
  const flatClaudePath = path.join(abortedClaudeBrain, `${flatClaudeId}.jsonl`);
  const flatClaudeRecords = [
    {
      type: 'user',
      cwd: flatOkfWs,
      timestamp: '2026-11-11T10:00:00Z',
      sessionId: flatClaudeId,
      message: { role: 'user', content: 'Update the power rail notes' }
    },
    {
      type: 'assistant',
      cwd: flatOkfWs,
      timestamp: '2026-11-11T10:00:02Z',
      sessionId: flatClaudeId,
      message: {
        id: 'msg_flat_1',
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'tu_f1', name: 'Bash', input: { command: 'node okf-lint/scripts/lint.js --drift' } },
          { type: 'tool_use', id: 'tu_f2', name: 'Bash', input: { command: 'node okf-query/scripts/query.js --search power' } },
          { type: 'tool_use', id: 'tu_f3', name: 'Edit', input: { file_path: path.join(flatOkfWs, 'okf', 'power-distribution.md') } },
          { type: 'tool_use', id: 'tu_f4', name: 'Bash', input: { command: 'node okf-maintain/scripts/maintain.js' } },
          { type: 'text', text: 'Checked and updated the power-distribution concept; maintain and lint pass.' }
        ]
      }
    }
  ];
  fs.writeFileSync(flatClaudePath, flatClaudeRecords.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const flatClaudeEval = learnMod.analyzeSingleTranscript(flatClaudePath, flatClaudeId);
  assert.equal(
    flatClaudeEval.conversation.gateCompliance.scorePercent,
    100,
    'Flat okf/ bundle session citing hyphenated workspace concept slug must achieve 100% gate compliance'
  );

  lintMod.getRepoCommitTimeMap(tempDir, true);
  const wsScopeHex = Buffer.from(path.resolve(tempDir).toLowerCase()).toString('hex').slice(-24);
  const v2Caches = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith(`okf-gitlog-v2-${wsScopeHex}-`));
  assert.ok(v2Caches.length > 0, 'getRepoCommitTimeMap must persist compact okf-gitlog-v2 cache in os.tmpdir()');
  const v2Payload = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), v2Caches[0]), 'utf8'));
  assert.equal(v2Payload.v, 2, 'okf-gitlog-v2 cache must declare schema v: 2');
  for (const [, mdRelList] of v2Payload.mdCommits || []) {
    for (const relP of mdRelList) {
      assert.ok(relP.endsWith('.md'), `mdCommits must store only .md co-modification paths, got: ${relP}`);
    }
  }

  // 19r. Test root hygiene / dotfile handling in okf-query (Tier 2B root-config fallback + zero query_miss telemetry)
  //      and in okf-learn (isRootHygieneQueryTarget filtering).
  assert.equal(queryMod.isRootHygieneFile('.gitignore'), true, 'isRootHygieneFile must recognize .gitignore');
  assert.equal(learnMod.isRootHygieneQueryTarget('.gitignore'), true, 'isRootHygieneQueryTarget must recognize .gitignore');
  assert.equal(learnMod.isRootHygieneQueryTarget('src/unmapped.ts'), false, 'isRootHygieneQueryTarget must not ignore source code files');

  const dotfileTelPath = path.join(tempDir, 'dotfile-tel.jsonl');
  const dotfileQueryOut = execSync(`node "${scripts.query}" --file .gitignore --telemetry "${dotfileTelPath}"`, {
    cwd: flatOkfWs
  }).toString();
  assert.ok(
    dotfileQueryOut.includes('repository hygiene/config file'),
    'okf-query --file .gitignore in bundle without root/git concept must note repository hygiene/config status'
  );
  const dotfileTelLines = fs.readFileSync(dotfileTelPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.equal(
    dotfileTelLines[0].anomalies.includes('query_miss'),
    false,
    'okf-query --file .gitignore must not record a query_miss telemetry anomaly'
  );

  fs.writeFileSync(
    path.join(flatOkfWs, 'okf', 'git-workflow.md'),
    '---\ntype: Playbook\ntitle: Git Workflow\ndescription: Branch and PR rules\ntags: [git, workflow]\ngenerated:\n  by: Claude/4.0\n  at: 2026-11-11T00:00:00Z\n---\n# Git Workflow\nUse feature branches.\n',
    'utf8'
  );
  const gitHygieneMatchOut = execSync(`node "${scripts.query}" --file .gitignore --telemetry "${dotfileTelPath}"`, {
    cwd: flatOkfWs
  }).toString();
  assert.ok(
    gitHygieneMatchOut.includes('[Concept: Git Workflow]'),
    'okf-query --file .gitignore must resolve git/workflow concept via Tier 2B root-config fallback'
  );

  // 19s. Test agent-spec/steering hygiene exemptions, .gitignore directory/char-class compilation & backticked dir acknowledgment,
  //      post-reset timestamp-less envelope filtering & continued-session citation carry-forward, and multi-line PR / npm --prefix slowCommands
  const wayfinderMod = require(scripts.taxonomy);

  // (1) Agent planning specs & steering files exempt from query_miss + backslash/forward-slash deduplication
  assert.equal(
    queryMod.isRootHygieneFile('docs/superpowers/specs/2026-10-28-questionnaire-design.md'),
    true,
    'isRootHygieneFile must recognize docs/superpowers/ planning specs'
  );
  assert.equal(
    queryMod.isRootHygieneFile('AGENTS.md'),
    true,
    'isRootHygieneFile must recognize steering files such as AGENTS.md'
  );
  assert.equal(
    learnMod.isRootHygieneQueryTarget('docs\\superpowers\\specs\\2026-10-28-questionnaire-design.md'),
    true,
    'isRootHygieneQueryTarget must recognize Windows-slashed docs/superpowers/ planning specs'
  );
  const specTelPath = path.join(tempDir, 'spec-hygiene-tel.jsonl');
  execSync(
    `node "${scripts.query}" --file docs/superpowers/specs/2026-10-28-questionnaire-design.md --telemetry "${specTelPath}"`,
    { cwd: flatOkfWs }
  );
  const specTelLines = fs.readFileSync(specTelPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.equal(
    specTelLines[0].anomalies.includes('query_miss'),
    false,
    'okf-query on docs/superpowers/specs/*.md must not record query_miss'
  );

  // (1b) Trailing-slash directory bindings (resource: src/pkg/, sources: [tests/]) & external scratchpad hygiene
  const dirBindWs = path.join(tempDir, 'dir-bind-ws');
  const externalScratchDir = path.join(tempDir, 'external-scratch');
  fs.mkdirSync(path.join(dirBindWs, 'okf'), { recursive: true });
  fs.mkdirSync(path.join(dirBindWs, 'src', 'pkg'), { recursive: true });
  fs.mkdirSync(path.join(dirBindWs, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(dirBindWs, 'unmapped'), { recursive: true });
  fs.writeFileSync(path.join(dirBindWs, 'src', 'pkg', 'worker.py'), '# worker\n', 'utf8');
  fs.writeFileSync(path.join(dirBindWs, 'tests', 'test_worker.py'), '# test\n', 'utf8');
  fs.writeFileSync(path.join(dirBindWs, 'unmapped', 'orphan-file.js'), '// unmapped\n', 'utf8');
  fs.writeFileSync(path.join(dirBindWs, 'okf', 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n', 'utf8');
  fs.writeFileSync(
    path.join(dirBindWs, 'okf', 'pkg-arch.md'),
    [
      '---',
      'type: Architecture',
      'title: Package Architecture',
      'description: Synthetic package for directory binding regression tests',
      'resource: src/pkg/',
      'sources:',
      '  - tests/',
      'generated:',
      '  by: Claude/4.0',
      '  at: 2026-12-01T00:00:00Z',
      '---',
      '# Package Architecture',
      'Covers worker module and tests.'
    ].join('\n') + '\n',
    'utf8'
  );

  const dirBindTelPath = path.join(tempDir, 'dir-bind-tel.jsonl');
  const primaryDirOut = execSync(
    `node "${scripts.query}" --file src/pkg/worker.py --telemetry "${dirBindTelPath}"`,
    { cwd: dirBindWs }
  ).toString();
  assert.ok(primaryDirOut.includes('[Concept: Package Architecture]'), 'Trailing-slash resource: src/pkg/ must match src/pkg/worker.py');

  const secondaryDirOut = execSync(
    `node "${scripts.query}" --file tests/test_worker.py --telemetry "${dirBindTelPath}"`,
    { cwd: dirBindWs }
  ).toString();
  assert.ok(secondaryDirOut.includes('[Concept: Package Architecture]'), 'Trailing-slash sources: [tests/] must match tests/test_worker.py');

  const externalScratchFile = path.join(externalScratchDir, 'claude', 's', '001', 'scratchpad', 'notes.md');
  fs.mkdirSync(path.dirname(externalScratchFile), { recursive: true });
  fs.writeFileSync(externalScratchFile, '# Scratch notes\n', 'utf8');
  const extScratchOut = execSync(
    `node "${scripts.query}" --file "${externalScratchFile}" --telemetry "${dirBindTelPath}"`,
    { cwd: dirBindWs }
  ).toString();
  assert.ok(
    extScratchOut.includes('repository hygiene/config file'),
    'okf-query on external scratchpad path must exit cleanly as hygiene/non-workspace path'
  );

  execSync(
    `node "${scripts.query}" --file unmapped/orphan-file.js --telemetry "${dirBindTelPath}"`,
    { cwd: dirBindWs }
  );

  const dirBindTelLines = fs.readFileSync(dirBindTelPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.deepEqual(dirBindTelLines[0].matchTiers, ['primary'], 'Trailing-slash resource: src/pkg/ must resolve at primary tier');
  assert.equal(dirBindTelLines[0].anomalies.includes('fallback_used'), false, 'Primary directory binding must not emit fallback_used');
  assert.equal(dirBindTelLines[0].anomalies.includes('query_miss'), false, 'Primary directory binding must not emit query_miss');
  assert.deepEqual(dirBindTelLines[1].matchTiers, ['secondary'], 'Trailing-slash sources: [tests/] must resolve at secondary tier');
  assert.equal(dirBindTelLines[1].anomalies.includes('fallback_used'), false, 'Secondary directory binding must not emit fallback_used');
  assert.equal(dirBindTelLines[1].anomalies.includes('query_miss'), false, 'Secondary directory binding must not emit query_miss');
  assert.equal(dirBindTelLines[2].anomalies.includes('query_miss'), false, 'External scratchpad file must not emit query_miss');
  assert.equal(dirBindTelLines[3].anomalies.includes('query_miss'), true, 'In-workspace unmapped source file must still emit query_miss');

  const repoRoot = path.resolve(__dirname, '..', '..');
  const { createBundleRemediation } = require(path.join(repoRoot, 'okf-learn', 'scripts', 'lib', 'bundle-remediation.js'));
  const { parseFrontmatter, resolveTelemetryPath } = require(path.join(repoRoot, 'scripts', 'lib', 'okf-core.js'));
  const remediationHelper = createBundleRemediation({ parseFrontmatter });
  assert.equal(
    remediationHelper.isQueryMissResolvedInBundle('file', 'src/pkg/worker.py', dirBindWs),
    true,
    'isQueryMissResolvedInBundle must recognize files inside directory resource: src/pkg/'
  );
  assert.equal(
    remediationHelper.isQueryMissResolvedInBundle('file', 'tests/test_worker.py', dirBindWs),
    true,
    'isQueryMissResolvedInBundle must recognize files inside directory sources: [tests/]'
  );
  assert.equal(
    learnMod.isRootHygieneQueryTarget(externalScratchFile, dirBindWs),
    true,
    'isRootHygieneQueryTarget must recognize external scratchpad paths'
  );
  assert.equal(
    learnMod.isRootHygieneQueryTarget(path.join(dirBindWs, 'unmapped', 'orphan-file.js'), dirBindWs),
    false,
    'isRootHygieneQueryTarget must not ignore in-workspace unmapped source files'
  );

  const { createTelemetryNudge } = require(path.join(repoRoot, 'okf-maintain', 'scripts', 'lib', 'telemetry-nudge.js'));
  const nudgeHelper = createTelemetryNudge({ resolveTelemetryPath });
  const nudgeTelPath = path.join(tempDir, 'nudge-scratch-tel.jsonl');
  fs.writeFileSync(
    nudgeTelPath,
    JSON.stringify({
      timestamp: new Date().toISOString(),
      skill: 'okf-query',
      workspaceRoot: dirBindWs,
      mode: 'file',
      query: externalScratchFile,
      matchCount: 0,
      anomalies: ['query_miss']
    }) + '\n',
    'utf8'
  );
  assert.equal(
    nudgeHelper.checkSessionAnomaliesForNudge(dirBindWs, ['--telemetry', nudgeTelPath]),
    null,
    'checkSessionAnomaliesForNudge must ignore external scratchpad query_miss telemetry entries'
  );

  // Deduplicate backslash vs forward-slash fileMissTargets in recommendations
  const dedupBrain = path.join(tempDir, 'dedup-miss-brain');
  const dedupConvId = '00000000-0000-4000-8000-00000000000d';
  const dedupConvDir = path.join(dedupBrain, dedupConvId, '.system_generated', 'logs');
  fs.mkdirSync(dedupConvDir, { recursive: true });
  fs.writeFileSync(
    path.join(dedupConvDir, 'transcript.jsonl'),
    [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-11-14T10:00:00Z', content: '<USER_REQUEST>Check unmapped module</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-11-14T10:00:05Z', content: 'Querying file.' },
      { step_index: 2, type: 'GENERIC', created_at: '2026-11-14T10:00:06Z', content: 'No matching OKF concepts found for file: src\\services\\missing_service.js' },
      { step_index: 3, type: 'GENERIC', created_at: '2026-11-14T10:00:07Z', content: 'step 3' },
      { step_index: 4, type: 'GENERIC', created_at: '2026-11-14T10:00:08Z', content: 'step 4' },
      { step_index: 5, type: 'GENERIC', created_at: '2026-11-14T10:00:09Z', content: 'step 5' }
    ].map(r => JSON.stringify(r)).join('\n') + '\n',
    'utf8'
  );
  const dedupTelPath = path.join(tempDir, 'dedup-tel.jsonl');
  fs.writeFileSync(
    dedupTelPath,
    JSON.stringify({
      timestamp: '2026-11-14T10:00:06Z',
      skill: 'okf-query',
      workspaceRoot: flatOkfWs,
      mode: 'file',
      query: 'src/services/missing_service.js',
      matchCount: 0,
      matchTiers: [],
      outputBytes: 0,
      durationMs: 12,
      anomalies: ['query_miss']
    }) + '\n',
    'utf8'
  );
  const dedupReport = learnMod.evaluateSkillsPerformance({
    conversationId: dedupConvId,
    brainDir: dedupBrain,
    telemetryPath: dedupTelPath,
    skillLearningsPath: path.join(tempDir, 'dedup-learnings.jsonl'),
    statePath: path.join(tempDir, 'dedup-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  const covRec = dedupReport.recommendations.find(r => r.category === 'concept-coverage');
  assert.ok(covRec, 'Expected concept-coverage recommendation for unmapped src/services/missing_service.js');
  assert.equal(
    (covRec.message.match(/src\/services\/missing_service\.js/g) || []).length,
    1,
    `Backslash and forward-slash paths must deduplicate to a single recommendation entry, got: ${covRec.message}`
  );

  // (2) .gitignore trailing-slash & character-class glob compilation + backticked ancestor directory acknowledgment
  const giWorkspace = path.join(tempDir, 'gitignore-subdir-ws');
  fs.mkdirSync(path.join(giWorkspace, '.git'), { recursive: true });
  fs.mkdirSync(path.join(giWorkspace, 'webapp', 'packages', 'LibPkg'), { recursive: true });
  fs.mkdirSync(path.join(giWorkspace, 'webapp', 'Bin'), { recursive: true });
  fs.mkdirSync(path.join(giWorkspace, 'webapp', '.nuget'), { recursive: true });
  fs.mkdirSync(path.join(giWorkspace, 'webapp', 'okf'), { recursive: true });
  fs.writeFileSync(path.join(giWorkspace, '.gitignore'), 'packages/\n[Bb]in/\n', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', 'packages', 'LibPkg', 'foo.dll'), 'bin', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', 'packages', 'LibPkg', 'manifest.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', 'Bin', 'app.cs'), '// generated', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', 'packages.config'), '<packages />', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', '.nuget', 'NuGet.targets'), '<Project />', 'utf8');
  fs.writeFileSync(path.join(giWorkspace, 'webapp', 'okf', 'index.md'), '---\nokf_version: "0.2"\n---\n# Index\n\n## Concepts\n\n- [Overview](/overview.md)\n', 'utf8');
  fs.writeFileSync(
    path.join(giWorkspace, 'webapp', 'okf', 'overview.md'),
    '---\ntype: Subsystem\ntitle: Overview\ndescription: App overview\ngenerated:\n  by: Claude/4.0\n  at: 2026-11-14T00:00:00Z\n---\n# Layout\n| Dir | Purpose |\n|---|---|\n| `packages/`, `.nuget/` | Package restore tooling |\n',
    'utf8'
  );
  const mPatterns = maintainMod.loadGitignorePatterns(path.join(giWorkspace, 'webapp'));
  const wPatterns = wayfinderMod.loadGitignorePatterns(path.join(giWorkspace, 'webapp'));
  assert.ok(mPatterns.some(re => re.test('packages/LibPkg/manifest.json')), 'maintain loadGitignorePatterns must ignore packages/ directory contents');
  assert.ok(mPatterns.some(re => re.test('Bin/app.cs')), 'maintain loadGitignorePatterns must respect [Bb]in/ character-class globs');
  assert.ok(!mPatterns.some(re => re.test('packages.config')), 'maintain loadGitignorePatterns must not match packages.config via packages/');
  assert.ok(wPatterns.some(re => re.test('packages/LibPkg/manifest.json')), 'wayfinder loadGitignorePatterns must ignore packages/ directory contents');
  assert.ok(wPatterns.some(re => re.test('Bin/app.cs')), 'wayfinder loadGitignorePatterns must respect [Bb]in/ character-class globs');
  assert.ok(!wPatterns.some(re => re.test('packages.config')), 'wayfinder loadGitignorePatterns must not match packages.config via packages/');
  assert.equal(
    maintainMod.isAcknowledgedInBundle('.nuget/NuGet.targets', '| `packages/`, `.nuget/` | package restore tooling |'),
    true,
    'isAcknowledgedInBundle must acknowledge files under backtick-quoted ancestor directories'
  );
  let giCheckOut;
  try {
    giCheckOut = JSON.parse(
      execSync(`node "${scripts.maintain}" --check --json`, { cwd: path.join(giWorkspace, 'webapp'), env: learnEnv }).toString()
    );
  } catch (err) {
    giCheckOut = JSON.parse((err.stdout || '').toString());
  }
  assert.ok(
    giCheckOut.unindexedFrontier.includes('packages.config'),
    `Tracked packages.config must remain in unindexedFrontier, got: ${JSON.stringify(giCheckOut.unindexedFrontier)}`
  );
  assert.ok(
    !giCheckOut.unindexedFrontier.includes('.nuget/NuGet.targets'),
    'File under backtick-quoted .nuget/ directory must be treated as acknowledged'
  );

  // (3) Pre-reset timestamp-less envelope flush filtering & continued-session multi-turn citation carry-forward
  const postResetBrain = path.join(tempDir, 'post-reset-claude-brain');
  fs.mkdirSync(postResetBrain, { recursive: true });
  const staleFlushedId = '00000000-0000-4000-8000-00000000000e';
  const staleFlushedPath = path.join(postResetBrain, `${staleFlushedId}.jsonl`);
  const watermarkMs = new Date('2026-11-14T12:00:00Z').getTime();
  const staleFlushedLines = [
    JSON.stringify({ type: 'user', timestamp: '2026-11-14T11:00:00Z', sessionId: staleFlushedId, message: { role: 'user', content: 'commit' } }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-11-14T11:00:05Z', sessionId: staleFlushedId, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
    JSON.stringify({ type: 'user', timestamp: '2026-11-14T11:00:06Z', sessionId: staleFlushedId, message: { role: 'user', content: 'thanks' } }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-11-14T11:00:07Z', sessionId: staleFlushedId, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Welcome.' }] } }),
    JSON.stringify({ type: 'cost-state', costUSD: 0.05 })
  ];
  fs.writeFileSync(staleFlushedPath, staleFlushedLines.join('\n') + '\n', 'utf8');
  const bumpedMtime = new Date(watermarkMs + 60000);
  fs.utimesSync(staleFlushedPath, bumpedMtime, bumpedMtime);

  const postResetCands = learnMod.discoverTranscriptCandidates({
    brainDir: postResetBrain,
    resetAtMs: watermarkMs
  });
  assert.equal(
    postResetCands.some(c => c.id === staleFlushedId),
    false,
    'discoverTranscriptCandidates must exclude pre-reset sessions whose mtime was only bumped by timestamp-less envelope records'
  );
  const directStaleEval = learnMod.analyzeSingleTranscript(staleFlushedPath, staleFlushedId, { resetAtMs: watermarkMs });
  assert.equal(
    directStaleEval.conversation.stepCount,
    0,
    'analyzeSingleTranscript must slice pre-reset timestamped records to 0 steps even when mtimeMs > resetAtMs'
  );

  // Continued multi-turn session: pre-reset had citations, post-reset has follow-up user turn + query/maintain without re-citing
  const contMultiId = '00000000-0000-4000-8000-00000000000f';
  const contMultiPath = path.join(postResetBrain, `${contMultiId}.jsonl`);
  const contMultiSteps = [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-11-14T11:30:00Z', content: '<USER_REQUEST>Investigate portal card</USER_REQUEST>' },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-14T11:30:10Z',
      content: 'OKF Check: [Portal Subsystem](file:///workspace/webapp/okf/portal.md).',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift' } }]
    },
    { step_index: 2, type: 'USER_INPUT', created_at: '2026-11-14T12:05:00Z', content: '<USER_REQUEST>Apply fix</USER_REQUEST>' },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-14T12:05:10Z',
      content: 'Applying fix and running tests.',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: 'node okf-query/scripts/query.js --file src/portal.ts' } },
        { name: 'edit_file', args: { Path: '/workspace/webapp/src/portal.ts' } },
        { name: 'run_command', args: { CommandLine: 'node okf-maintain/scripts/maintain.js' } }
      ]
    }
  ];
  fs.writeFileSync(contMultiPath, contMultiSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const contMultiEval = learnMod.analyzeSingleTranscript(contMultiPath, contMultiId, { resetAtMs: watermarkMs });
  assert.ok(
    contMultiEval.conversation.gateCompliance.conceptCitations > 0,
    'Continued multi-turn session must carry forward pre-reset conceptCitations into post-reset slice'
  );
  assert.equal(
    contMultiEval.conversation.gateCompliance.scorePercent,
    100,
    'Continued multi-turn session with pre-reset lint + citations and post-reset query + maintain must score 100%'
  );

  // (4) Multi-line PowerShell PR pipeline & npm --prefix test/build slowCommands exclusion + "should be able to" filter
  const multiLineConvId = '00000000-0000-4000-8000-000000000010';
  const multiLinePath = path.join(tempDir, `${multiLineConvId}.jsonl`);
  const multiLineSteps = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-11-14T13:00:00Z',
      content: '<USER_REQUEST>when i stage an item the ui adds another automatically. we should be able to select these freely</USER_REQUEST>'
    },
    {
      step_index: 1,
      type: 'GENERIC',
      created_at: '2026-11-14T13:01:00Z',
      content: [
        'Tool is running as a background task with task id: conv/task-1',
        'Task Description: node okf-maintain/scripts/maintain.js',
        'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
        'git push -u origin fix/branch',
        'gh pr create --base main --head fix/branch --title "fix" --body "ok"',
        'Task logs are available at: file:///tmp/task-1.log'
      ].join('\n')
    },
    {
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-11-14T13:02:00Z',
      content: 'Tool is running as a background task\nTask Description: npm --prefix frontend test -- --run src/App.test.tsx; npm --prefix frontend run build; node okf-maintain/scripts/maintain.js'
    },
    {
      step_index: 3,
      type: 'GENERIC',
      created_at: '2026-11-14T13:03:00Z',
      content: 'Tool is running as a background task\nTask Description: node scripts/verify-local.js --only app,okf; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node okf-maintain/scripts/maintain.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node okf-lint/scripts/lint.js --drift'
    },
    {
      step_index: 4,
      type: 'GENERIC',
      created_at: '2026-11-14T13:04:00Z',
      content: 'Tool is running as a background task\nTask Description: node okf-maintain/scripts/maintain.js; if ($LASTEXITCODE -eq 0) { node okf-lint/scripts/lint.js --drift }; if ($LASTEXITCODE -eq 0) { git add docs/okf/log.md; git commit -m "docs: update"; git push -u origin feat/demo; gh pr create --title "docs" --body "ok" }'
    }
  ];
  fs.writeFileSync(multiLinePath, multiLineSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const multiLineEval = learnMod.analyzeSingleTranscript(multiLinePath, multiLineConvId);
  assert.equal(
    multiLineEval.conversation.friction.slowCommands.length,
    0,
    'Backgrounded multi-line PR pipelines, custom verification scripts, and conditional git/gh blocks must not trigger slowCommands'
  );
  assert.equal(
    learnMod.isPureOkfShellCommand('cd /workspace/webapp; node okf-maintain/scripts/maintain.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; if ($LASTEXITCODE -eq 0) { node okf-lint/scripts/lint.js --drift }'),
    true,
    'isPureOkfShellCommand must return true for pure OKF chains with PowerShell exit-code guards'
  );
  assert.equal(
    learnMod.isPureOkfShellCommand('node scripts/verify-local.js --only app,okf; node okf-maintain/scripts/maintain.js'),
    false,
    'isPureOkfShellCommand must return false when chained with custom non-OKF scripts'
  );
  assert.equal(
    learnMod.isPureOkfShellCommand('node okf-maintain/scripts/maintain.js; if ($LASTEXITCODE -eq 0) { git push -u origin feat/demo }'),
    false,
    'isPureOkfShellCommand must inspect PowerShell if-blocks recursively and reject non-OKF bodies'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('when i stage an item the ui adds another automatically. we should be able to select these freely'),
    false,
    'isUserCorrectionTurn must ignore "should be able to" feature requirement phrasing'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('/okf-wayfinder I would like to define concepts that should be tailored to user roles'),
    false,
    'isUserCorrectionTurn must ignore /okf-wayfinder workflow invocations'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('should we also allow overriding which endpoint should be used?'),
    false,
    'isUserCorrectionTurn must ignore "which ... should be" design questions'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('do we have documented that no user of any level can view another tenant?'),
    false,
    'isUserCorrectionTurn must ignore mid-sentence determiner "no <noun>" in questions'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn("can you generate an image of the diagram. i still don't see it clearly"),
    false,
    'isUserCorrectionTurn must ignore adverb-modified "i still don\'t see" phrasing'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('the service is no longer streaming events after the refactor'),
    true,
    'isUserCorrectionTurn must still capture "no longer" regression reports'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('No, that is not what I asked for'),
    true,
    'isUserCorrectionTurn must still capture sentence-initial "No," corrections'
  );

  // Cross-workspace concept-coverage recommendation scoping
  const extWs = path.join(tempDir, 'external-webapp');
  fs.mkdirSync(path.join(extWs, 'docs', 'okf'), { recursive: true });
  const extTelPath = path.join(tempDir, 'ext-ws-telemetry.jsonl');
  fs.writeFileSync(
    extTelPath,
    JSON.stringify({
      timestamp: '2026-11-26T08:00:00Z',
      skill: 'okf-query',
      workspaceRoot: extWs,
      mode: 'file',
      query: 'deploy-plan.sh',
      matchCount: 0,
      matchTiers: [],
      outputBytes: 0,
      durationMs: 10,
      anomalies: ['query_miss']
    }) + '\n',
    'utf8'
  );
  const extScopeReport = learnMod.evaluateSkillsPerformance({
    conversationId: '00000000-0000-4000-8000-000000000001',
    brainDir: path.join(tempDir, 'empty-brain'),
    telemetryPath: extTelPath,
    skillLearningsPath: path.join(tempDir, 'ext-learnings.jsonl'),
    statePath: path.join(tempDir, 'ext-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  const extCovRec = extScopeReport.recommendations.find(r => r.category === 'concept-coverage');
  assert.ok(extCovRec, 'Expected concept-coverage recommendation for cross-workspace miss');
  assert.ok(
    extCovRec.message.includes('deploy-plan.sh [in ') && extCovRec.message.includes('--bundle <workspace>/docs/okf'),
    `Cross-workspace miss recommendation must annotate external workspace and --bundle flag, got: ${extCovRec.message}`
  );

  // Harness-safe default output budget (<9.5KB), --budget override, matching-section retention in okf-query,
  // plus truncatedQueries detection, single-quoted inline array parsing, and "why is ... instead of" filter in okf-learn.
  assert.ok(
    Buffer.byteLength(budgetedHeavyOut, 'utf8') <= 9500,
    `Default multi-concept okf-query output must stay <= 9500B to avoid CLI middle-truncation, got ${Buffer.byteLength(budgetedHeavyOut, 'utf8')}B`
  );
  const customBudgetOut = execSync(`node "${scripts.query}" --file src/routes/settings_route.js --budget 16000`, {
    cwd: queryPerfWorkspace,
    env: { ...learnEnv, OKF_DISABLE_TELEMETRY: '1' }
  }).toString();
  assert.ok(
    Buffer.byteLength(customBudgetOut, 'utf8') > 9500 && Buffer.byteLength(customBudgetOut, 'utf8') <= 16500,
    `--budget 16000 must allow larger output up to ~16KB, got ${Buffer.byteLength(customBudgetOut, 'utf8')}B`
  );

  const deepMatchConceptPath = path.join(queryPerfBundle, 'specs', 'deep_match_spec.md');
  fs.writeFileSync(
    deepMatchConceptPath,
    [
      '---',
      'type: Specification',
      'title: Deep Section Match Spec',
      'description: Concept with large non-matching intro and deep matching sections.',
      'tags: [routing, throttle]',
      'generated:',
      '  by: Antigravity/4.0',
      '  at: 2026-12-02T00:00:00Z',
      '---',
      '# Introduction',
      'INTRO_FILLER_LINE '.repeat(450),
      '',
      '# Rate Limiter Bucket Isolation',
      'BUCKET_ISOLATION_NEEDLE ' + 'RATE_DETAIL '.repeat(350),
      '',
      '# Telemetry Rate Handling',
      'TELEMETRY_NEEDLE ' + 'TELEMETRY_DETAIL '.repeat(350),
      ''
    ].join('\n'),
    'utf8'
  );
  const deepSearchOut = execSync(`node "${scripts.query}" --search "BUCKET_ISOLATION_NEEDLE TELEMETRY_NEEDLE"`, {
    cwd: queryPerfWorkspace,
    env: { ...learnEnv, OKF_DISABLE_TELEMETRY: '1' }
  }).toString();
  assert.ok(
    Buffer.byteLength(deepSearchOut, 'utf8') <= 9500,
    `Default --search output with oversized matching sections must stay <= 9500B, got ${Buffer.byteLength(deepSearchOut, 'utf8')}B`
  );
  assert.ok(
    deepSearchOut.includes('[Matching Sections for "BUCKET_ISOLATION_NEEDLE TELEMETRY_NEEDLE"]') &&
      deepSearchOut.includes('BUCKET_ISOLATION_NEEDLE'),
    'okf-query --search must retain ranked matching sections instead of falling back to the top of the file when combined sections exceed budget'
  );
  fs.unlinkSync(deepMatchConceptPath);

  // Single-quoted inline array frontmatter parsing in learn.js
  const parsedSingleQuoteFm = learnMod.parseFrontmatter(
    "---\ntype: Concept\ntitle: Quoted Tags\ntags: ['alpha', 'beta']\n---\nBody\n"
  );
  assert.deepStrictEqual(
    parsedSingleQuoteFm.tags,
    ['alpha', 'beta'],
    'learn.js parseFrontmatter must parse single-quoted inline YAML arrays without throwing ReferenceError'
  );

  // Explanatory "why is ... instead of" question vs. real "instead of" correction
  assert.equal(
    learnMod.isUserCorrectionTurn('why is worker-A on slot_1 instead of slot_0. does it matter'),
    false,
    'isUserCorrectionTurn must ignore explanatory "why is ... instead of" curiosity questions'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('use slot_0 instead of slot_1 for the primary worker'),
    true,
    'isUserCorrectionTurn must still capture imperative "instead of" corrections'
  );
  assert.equal(
    learnMod.isUserCorrectionTurn('why did you use slot_1 instead of slot_0?'),
    true,
    'isUserCorrectionTurn must still capture "why did you ... instead of" corrections'
  );

  // truncatedQueries (>9.5KB) vs contextBloat (>40KB) vs chained small OKF block + large non-OKF output
  const truncConvId = '00000000-0000-4000-8000-000000000002';
  const truncConvRoot = path.join(mockBrainDir, truncConvId, '.system_generated');
  fs.mkdirSync(path.join(truncConvRoot, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(truncConvRoot, 'steps', '2'), { recursive: true });
  fs.mkdirSync(path.join(truncConvRoot, 'steps', '3'), { recursive: true });
  const truncOkfPath = path.join(truncConvRoot, 'steps', '2', 'output.txt');
  const truncSmallOkfChainedPath = path.join(truncConvRoot, 'steps', '3', 'output.txt');
  fs.writeFileSync(
    truncOkfPath,
    '=== OKF CONTEXT BLOCK (2 concept(s) found) ===\n' + 'Q'.repeat(15000) + '\n========================================\n',
    'utf8'
  );
  fs.writeFileSync(
    truncSmallOkfChainedPath,
    '=== OKF CONTEXT BLOCK (1 concept(s) found) ===\n' + 'S'.repeat(3000) + '\n========================================\n' + 'G'.repeat(18000),
    'utf8'
  );
  const truncTranscriptPath = path.join(truncConvRoot, 'logs', 'transcript.jsonl');
  const truncSteps = [
    { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-02T10:00:00Z', content: '<USER_REQUEST>\nInspect routing module\n</USER_REQUEST>' },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-02T10:00:02Z',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift; node okf-query/scripts/query.js --search "routing"' } }
      ]
    },
    {
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-02T10:00:05Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${truncOkfPath.replace(/\\/g, '/')}.`
    },
    {
      step_index: 3,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-02T10:00:08Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${truncSmallOkfChainedPath.replace(/\\/g, '/')}.`
    },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-02T10:00:12Z',
      content: 'OKF Check: inspected concepts/routing.md.'
    }
  ];
  fs.writeFileSync(truncTranscriptPath, truncSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const truncEval = learnMod.evaluateSkillsPerformance({
    conversationId: truncConvId,
    brainDir: mockBrainDir,
    telemetryPath: path.join(tempDir, 'trunc-empty-tel.jsonl'),
    skillLearningsPath: path.join(tempDir, 'trunc-empty-learnings.jsonl'),
    statePath: path.join(tempDir, 'trunc-empty-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.equal(
    truncEval.conversation.friction.contextBloat.length,
    0,
    'A 15KB truncated OKF CONTEXT BLOCK must not trigger >40KB contextBloat'
  );
  assert.equal(
    truncEval.conversation.friction.truncatedQueries.length,
    1,
    'truncatedQueries must detect the 15KB truncated OKF CONTEXT BLOCK and ignore the 3KB OKF block chained with large non-OKF output'
  );
  assert.equal(truncEval.conversation.friction.truncatedQueries[0].step, 2);
  assert.ok(
    truncEval.recommendations.some(r => r.category === 'context-truncation'),
    'learn.js must emit a context-truncation recommendation when truncatedQueries is non-empty'
  );

  // Transcript lastActivityMs ordering: newer substantive conversation must outrank older Claude Code session
  // whose mtimeMs was bumped or appended with non-conversation envelope records (frame-link, away_summary, cost-state).
  const activityOrderBrain = path.join(tempDir, 'activity-order-brain');
  const olderClaudeId = '00000000-0000-4000-8000-000000000010';
  const olderClaudePath = path.join(activityOrderBrain, olderClaudeId + '.jsonl');
  fs.mkdirSync(activityOrderBrain, { recursive: true });
  const olderClaudeLines = [
    JSON.stringify({
      type: 'user',
      timestamp: '2026-12-01T10:00:00Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: olderClaudeId,
      message: { role: 'user', content: 'Check the gateway service health endpoint.' }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-01T10:01:00Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: olderClaudeId,
      message: { id: 'msg_ao_1', role: 'assistant', content: [{ type: 'text', text: 'Inspecting GatewayService.' }] }
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-12-01T10:02:00Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: olderClaudeId,
      message: { role: 'user', content: 'Thanks, looks good.' }
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-01T10:02:30Z',
      cwd: '/home/jdoe/projects/webapp',
      sessionId: olderClaudeId,
      message: { id: 'msg_ao_2', role: 'assistant', content: [{ type: 'text', text: 'All checks passed.' }] }
    }),
    JSON.stringify({ type: 'frame-link', timestamp: '2026-12-03T15:00:00Z', sessionId: olderClaudeId }),
    JSON.stringify({ type: 'system', subtype: 'away_summary', timestamp: '2026-12-03T15:05:00Z', sessionId: olderClaudeId }),
    JSON.stringify({ type: 'cost-state', sessionId: olderClaudeId })
  ];
  fs.writeFileSync(olderClaudePath, olderClaudeLines.join('\n') + '\n', 'utf8');
  const bumpedOldMtime = new Date('2026-12-03T16:00:00Z');
  fs.utimesSync(olderClaudePath, bumpedOldMtime, bumpedOldMtime);

  const newerAgyId = '00000000-0000-4000-8000-000000000011';
  const newerAgyDir = path.join(activityOrderBrain, newerAgyId, '.system_generated', 'logs');
  fs.mkdirSync(newerAgyDir, { recursive: true });
  const newerAgyPath = path.join(newerAgyDir, 'transcript.jsonl');
  const newerAgyLines = [
    { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-02T14:00:00Z', content: '<USER_REQUEST>Add retry backoff to GatewayService</USER_REQUEST>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-02T14:01:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node okf-lint/scripts/lint.js --drift' } }] },
    { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-02T14:02:00Z', content: 'lint ok' },
    { step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-02T14:03:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node okf-query/scripts/query.js --file src/gateway.js' } }] },
    { step_index: 4, type: 'GENERIC', status: 'DONE', created_at: '2026-12-02T14:04:00Z', content: '=== OKF CONTEXT BLOCK (1 concept(s) found) ===' },
    { step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-02T14:05:00Z', content: 'OKF Check: updated GatewayService retry logic.' }
  ];
  fs.writeFileSync(newerAgyPath, newerAgyLines.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const olderFileMtime = new Date('2026-12-02T14:05:10Z');
  fs.utimesSync(newerAgyPath, olderFileMtime, olderFileMtime);

  const activityOrderedCands = learnMod.discoverTranscriptCandidates({ brainDir: activityOrderBrain });
  assert.equal(activityOrderedCands.length, 2, 'activityOrderBrain must discover both substantive transcripts');
  assert.equal(
    activityOrderedCands[0].id,
    newerAgyId,
    'discoverTranscriptCandidates must rank newer conversation activity above older bumped-mtime envelope sessions'
  );
  assert.ok(
    activityOrderedCands[0].lastActivityMs > activityOrderedCands[1].lastActivityMs,
    'Newer conversation must have strictly higher lastActivityMs than older envelope-bumped session'
  );
  const activityLatestEval = learnMod.evaluateSkillsPerformance({
    brainDir: activityOrderBrain,
    telemetryPath: path.join(tempDir, 'activity-empty-tel.jsonl'),
    skillLearningsPath: path.join(tempDir, 'activity-empty-learnings.jsonl'),
    statePath: path.join(tempDir, 'activity-empty-state.json'),
    workspaceRoot: flatOkfWs,
    bundleRoot: path.join(flatOkfWs, 'okf')
  });
  assert.equal(
    activityLatestEval.conversation.conversationId,
    newerAgyId,
    'evaluateSkillsPerformance --latest must select the session with most recent conversation activity'
  );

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

  const transcriptHelpers = require(path.join(repoRoot, 'okf-learn', 'scripts', 'lib', 'transcript-helpers.js'));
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
  const transcriptDiscovery = require(path.join(repoRoot, 'okf-learn', 'scripts', 'lib', 'transcript-discovery.js'));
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
