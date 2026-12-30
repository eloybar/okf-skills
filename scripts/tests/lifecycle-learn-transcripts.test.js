'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { SCRIPTS, createTempDir, initGitRepo, cleanupDir } = require('./helpers.js');

test('OKF learn transcript analysis, citation matching, gitignore scoping, and discovery ordering', () => {
  const tempDir = createTempDir('okf-learn-transcripts-');
  const scripts = SCRIPTS;
  const maintainMod = require(scripts.maintain);
  const lintMod = require(scripts.lint);
  const learnMod = require(scripts.learn);
  const learnEnv = { ...process.env, OKF_TELEMETRY_PATH: path.join(tempDir, 'learn-tel.jsonl'), OKF_DISABLE_TELEMETRY: '0' };
  initGitRepo(tempDir);
  fs.writeFileSync(path.join(tempDir, 'README.md'), '# Sandbox\n', 'utf8');
  execSync('git add . && git commit -m "chore: init"', { cwd: tempDir, stdio: 'ignore' });

  try {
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
  const truncBrainDir = path.join(tempDir, 'trunc-brain');
  const truncConvRoot = path.join(truncBrainDir, truncConvId, '.system_generated');
  fs.mkdirSync(path.join(truncConvRoot, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(truncConvRoot, 'steps', '2'), { recursive: true });
  fs.mkdirSync(path.join(truncConvRoot, 'steps', '3'), { recursive: true });
  const truncOkfPath = path.join(truncConvRoot, 'steps', '2', 'output.txt');
  const truncSmallOkfChainedPath = path.join(truncConvRoot, 'steps', '3', 'output.txt');
  const truncRgTestOutputPath = path.join(truncConvRoot, 'steps', '4', 'output.txt');
  fs.mkdirSync(path.join(truncConvRoot, 'steps', '4'), { recursive: true });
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
  fs.writeFileSync(
    truncRgTestOutputPath,
    "1845:    '=== OKF CONTEXT BLOCK (1 concept(s) found) ===\\n' +\n" + '1846:  File: concepts/routing.md\n' + 'R'.repeat(14000) + '\n========================================\n',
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
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-02T10:00:10Z',
      content: `The tool's output was truncated due to being too long. You can find the full output in a file at file:///${truncRgTestOutputPath.replace(/\\/g, '/')}.`
    },
    {
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-02T10:00:12Z',
      content: 'OKF Check: inspected concepts/routing.md.'
    }
  ];
  fs.writeFileSync(truncTranscriptPath, truncSteps.map(s => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  const truncEval = learnMod.evaluateSkillsPerformance({
    conversationId: truncConvId,
    brainDir: truncBrainDir,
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
  assert.equal(
    learnMod.measureOkfContextBlockBytes(fs.readFileSync(truncRgTestOutputPath, 'utf8')),
    0,
    'measureOkfContextBlockBytes must ignore quoted/line-numbered rg output containing OKF CONTEXT BLOCK'
  );
  assert.equal(
    truncEval.conversation.efficacy.injectedConcepts.length,
    0,
    'Truncated rg output containing quoted OKF CONTEXT BLOCK must not pollute injectedConcepts'
  );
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
  } finally {
    cleanupDir(tempDir);
  }
});
