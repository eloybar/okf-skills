const assert = require('assert').strict;
const path = require('path');

console.log('Starting OKF Frontmatter Parser Unit Tests...\n');

const okfCore = require('./lib/okf-core.js');
const { execFileSync } = require('child_process');

const parsers = {
  'okf-core': okfCore.parseFrontmatter,
  'okf-lint': require('../okf-lint/scripts/lint.js').parseFrontmatter,
  'okf-maintain': require('../okf-maintain/scripts/maintain.js').parseFrontmatter,
  'okf-query': require('../okf-query/scripts/query.js').parseFrontmatter,
  'okf-prune': require('../okf-maintain/scripts/prune.js').parseFrontmatter,
  'okf-upgrade': require('../okf-maintain/scripts/upgrade.js').parseFrontmatter,
  'okf-wayfinder': require('../okf-wayfinder/scripts/wayfinder_taxonomy.js').parseFrontmatter,
  'okf-learn': require('../okf-learn/scripts/learn.js').parseFrontmatter,
  'okf-visualize': (content) => require('../okf-visualize/scripts/visualize.js').parseFrontmatter(content).frontmatter
};

for (const [parserName, parseFm] of Object.entries(parsers)) {
  console.log(`Testing parser in [${parserName}]...`);

  // Test 1: Returns null or empty object on missing frontmatter
  const test1 = parseFm('# Title\n\nNo frontmatter here.');
  if (parserName === 'okf-visualize') {
    assert.deepStrictEqual(test1, {}, `[${parserName}] Test 1 Failed: Should return empty object on missing frontmatter`);
  } else {
    assert.strictEqual(test1, null, `[${parserName}] Test 1 Failed: Should return null on missing frontmatter`);
  }

  // Test 2: Returns null or empty object on unclosed frontmatter
  const test2 = parseFm('---\ntype: Concept\ntitle: Unclosed\n');
  if (parserName === 'okf-visualize') {
    assert.deepStrictEqual(test2, {}, `[${parserName}] Test 2 Failed: Should return empty object on unclosed frontmatter`);
  } else {
    assert.strictEqual(test2, null, `[${parserName}] Test 2 Failed: Should return null on unclosed frontmatter`);
  }

  // Test 3: Basic scalar frontmatter
  const test3 = parseFm(`---
type: Concept
title: Simple Concept
description: A simple test concept.
status: stable
---

# Content
`);
  assert.ok(test3, `[${parserName}] Test 3 Failed: parsed result should be truthy`);
  assert.strictEqual(test3.type, 'Concept');
  assert.strictEqual(test3.title, 'Simple Concept');
  assert.strictEqual(test3.status, 'stable');

  // Test 4: Commas inside quoted scalar strings
  const test4 = parseFm(`---
type: BigQuery Table
title: "Orders, Refunds, and Transactions"
description: "One row per customer order, partitioned by date."
resource: https://example.com/api:v1/data
---
`);
  assert.strictEqual(test4.title, 'Orders, Refunds, and Transactions');
  assert.strictEqual(test4.description, 'One row per customer order, partitioned by date.');
  assert.strictEqual(test4.resource, 'https://example.com/api:v1/data');

  // Test 5: Inline array with commas inside quotes
  const test5 = parseFm(`---
type: Concept
tags: [core, "finance, billing", analytics]
---
`);
  assert.ok(Array.isArray(test5.tags), `[${parserName}] Test 5 Failed: tags should be an array`);
  assert.strictEqual(test5.tags.length, 3);
  assert.strictEqual(test5.tags[0], 'core');
  assert.strictEqual(test5.tags[1], 'finance, billing');
  assert.strictEqual(test5.tags[2], 'analytics');

  // Test 6: Inline object with commas inside quotes
  const test6 = parseFm(`---
type: Concept
author: { name: "Smith, John", role: "architect" }
---
`);
  assert.ok(typeof test6.author === 'object');
  assert.strictEqual(test6.author.name, 'Smith, John');
  assert.strictEqual(test6.author.role, 'architect');

  // Test 7: Multiline array of strings
  const test7 = parseFm(`---
type: Concept
tags:
  - security
  - "auth, oauth2"
  - tokens
---
`);
  assert.ok(Array.isArray(test7.tags));
  assert.strictEqual(test7.tags.length, 3);
  assert.strictEqual(test7.tags[0], 'security');
  assert.strictEqual(test7.tags[1], 'auth, oauth2');
  assert.strictEqual(test7.tags[2], 'tokens');

  // Test 8: Multiline list of inline objects
  const test8 = parseFm(`---
type: Concept
verified:
  - { by: "human:tester, lead", at: 2026-08-01T00:00:00Z }
  - { by: process:ci, at: 2026-08-02T00:00:00Z }
---
`);
  assert.ok(Array.isArray(test8.verified));
  assert.strictEqual(test8.verified.length, 2);
  assert.strictEqual(test8.verified[0].by, 'human:tester, lead');
  assert.strictEqual(test8.verified[0].at, '2026-08-01T00:00:00Z');
  assert.strictEqual(test8.verified[1].by, 'process:ci');

  // Test 9: Multiline list of structured objects (sources)
  const test9 = parseFm(`---
type: Concept
sources:
  - id: doc-1
    resource: https://example.com/api
    title: "API, v2 Documentation"
  - id: doc-2
    resource: /concepts/other.md
    title: Other Concept
---
`);
  assert.ok(Array.isArray(test9.sources));
  assert.strictEqual(test9.sources.length, 2);
  assert.strictEqual(test9.sources[0].id, 'doc-1');
  assert.strictEqual(test9.sources[0].title, 'API, v2 Documentation');
  assert.strictEqual(test9.sources[1].id, 'doc-2');
  assert.strictEqual(test9.sources[1].resource, '/concepts/other.md');

  // Test 10: Nested structured mapping (generated block)
  const test10 = parseFm(`---
type: Concept
generated:
  by: antigravity/3.8
  at: 2026-10-10T12:00:00Z
---
`);
  assert.ok(typeof test10.generated === 'object');
  assert.strictEqual(test10.generated.by, 'antigravity/3.8');
  assert.strictEqual(test10.generated.at, '2026-10-10T12:00:00Z');

  // Test 11: CRLF line endings
  const test11 = parseFm("---\r\ntype: Concept\r\ntitle: Windows CRLF\r\ntags: [crlf, win]\r\n---\r\nBody text\r\n");
  assert.ok(test11);
  assert.strictEqual(test11.type, 'Concept');
  assert.strictEqual(test11.title, 'Windows CRLF');
  assert.deepStrictEqual(test11.tags, ['crlf', 'win']);

  // Test 12: Comments and empty lines inside frontmatter
  const test12 = parseFm(`---
# Leading comment
type: Concept

# Mid comment
title: Comments Inside
# Trailing comment
---
`);
  assert.ok(test12);
  assert.strictEqual(test12.type, 'Concept');
  assert.strictEqual(test12.title, 'Comments Inside');

  // Test 13: Multiline list of shorthand strings in sources (including unquoted file:// and https:// URIs)
  const test13 = parseFm(`---
type: Concept
sources:
  - local-hub/src/sync/cloud-sync.ts
  - file:///workspace/app/src/index.js
  - https://example.com/spec.md
---
`);
  assert.ok(Array.isArray(test13.sources));
  assert.strictEqual(test13.sources.length, 3);
  assert.strictEqual(test13.sources[0], 'local-hub/src/sync/cloud-sync.ts');
  assert.strictEqual(test13.sources[1], 'file:///workspace/app/src/index.js');
  assert.strictEqual(test13.sources[2], 'https://example.com/spec.md');

  // Test 14: Multiline YAML block scalars (literal | / |- and folded > / >-)
  const test14 = parseFm(`---
type: Concept
description: |-
  First line of literal block
  Second line preserved verbatim
summary: >-
  Folded line one
  folded line two

  Second paragraph here
sources:
  - id: s1
    resource: src/engine.js
    notes: |-
      Nested block scalar
      inside source item
---
`);
  assert.strictEqual(test14.description, 'First line of literal block\nSecond line preserved verbatim');
  assert.strictEqual(test14.summary, 'Folded line one folded line two\nSecond paragraph here');
  assert.strictEqual(test14.sources[0].notes, 'Nested block scalar\ninside source item');

  // Test 15: Trailing inline comments (preserving # inside quotes and URI fragments)
  const test15 = parseFm(`---
type: Concept # core concept type
title: "Color #ff0000 Guide" # inline comment after quote
status: stable # active lifecycle
resource: https://example.com/docs/spec.md#section-2 # trailing comment after URI fragment
tags: [core, "tag #1", ops] # comment after inline array
---
`);
  assert.strictEqual(test15.type, 'Concept');
  assert.strictEqual(test15.title, 'Color #ff0000 Guide');
  assert.strictEqual(test15.status, 'stable');
  assert.strictEqual(test15.resource, 'https://example.com/docs/spec.md#section-2');
  assert.deepStrictEqual(test15.tags, ['core', 'tag #1', 'ops']);

  // Test 16: Escaped quotes in double- and single-quoted scalars
  const test16 = parseFm(`---
type: Concept
title: "He said \\"hello\\" to OKF"
description: 'It''s portable'
---
`);
  assert.strictEqual(test16.title, 'He said "hello" to OKF');
  assert.strictEqual(test16.description, "It's portable");

  console.log(`✓ All 16 test cases passed for [${parserName}].`);
}

console.log('\nTesting shared core utilities in [scripts/lib/okf-core.js]...');
const sampleFm = {
  okf_version: '0.2',
  type: 'Attested Computation',
  title: 'Revenue, Refunds & Net Sales',
  resource: 'bigquery://prod.finance.revenue',
  tags: ['finance', 'core, billing'],
  status: 'stable',
  generated: { by: 'Antigravity/4.0', at: '2026-11-02T00:00:00Z' },
  sources: [
    'src/queries/revenue.sql',
    { id: 'spec-1', resource: 'https://example.com/spec', title: 'Finance Spec', usage_count: '15' }
  ],
  runtime: 'bigquery',
  computation: 'file:///src/queries/revenue.sql',
  executor: { resource: 'file:///src/run-executor.js', receipt: ['job_id', 'bytes_billed'] },
  attester: { resource: 'file:///src/run-attester.js' }
};
const serialized = okfCore.serializeFrontmatter(sampleFm);
const reparsed = okfCore.parseFrontmatter(serialized + '\n\n# Body\n');
assert.strictEqual(reparsed.type, sampleFm.type);
assert.strictEqual(reparsed.title, sampleFm.title);
assert.deepStrictEqual(reparsed.tags, sampleFm.tags);
assert.strictEqual(reparsed.sources[0], 'src/queries/revenue.sql');
assert.strictEqual(reparsed.sources[1].id, 'spec-1');
assert.deepStrictEqual(reparsed.executor.receipt, ['job_id', 'bytes_billed']);
assert.strictEqual(okfCore.normalizeActor('agent:Claude/3.5'), 'Claude/3.5');
assert.strictEqual(okfCore.normalizeActor('human:alice'), 'human:alice');
assert.strictEqual(okfCore.resolveResourceLocalPath('bigquery://prod.finance.revenue', process.cwd()), null);
assert.strictEqual(okfCore.resolveResourceLocalPath('src/ (excluding tests/)', process.cwd()), null);
assert.strictEqual(okfCore.resolveResourceLocalPath('src/pkg/', process.cwd()).endsWith(path.sep), false);
assert.strictEqual(okfCore.isRootHygieneFile('.gitignore'), true);
assert.strictEqual(okfCore.isRootHygieneFile('LICENSE'), true);
assert.strictEqual(okfCore.isRootHygieneFile('scratchpad/report.md'), true);
assert.strictEqual(okfCore.isRootHygieneFile('/tmp/claude/s/001/scratchpad/report.md'), true);
assert.strictEqual(okfCore.isRootHygieneFile('src/auth.js'), false);
assert.strictEqual(okfCore.computeTrustTier({}), 'unverified');
assert.strictEqual(okfCore.computeTrustTier({ verified: [{ by: 'process:ci-bot', at: '2026-11-10T00:00:00Z' }] }), 'machine-confirmed');
assert.strictEqual(okfCore.computeTrustTier({ verified: [{ by: 'human:reviewer', at: '2026-11-10T00:00:00Z' }] }), 'human-reviewed');
const uris = okfCore.collectConceptResourceUris(reparsed);
assert.strictEqual(uris.length, 6);
const repoConceptsDir = path.resolve(__dirname, '..', 'docs', 'okf', 'concepts');
for (const cFile of require('fs').readdirSync(repoConceptsDir).filter(f => f.endsWith('.md'))) {
  const cFm = okfCore.parseFrontmatter(require('fs').readFileSync(path.join(repoConceptsDir, cFile), 'utf8'));
  assert.notStrictEqual(okfCore.computeTrustTier(cFm), 'unverified', `docs/okf/concepts/${cFile} must carry verified provenance`);
}
console.log('✓ All shared core serialization, URI resolution, and actor normalization tests passed.');

console.log('\nVerifying skill & index.html synchronization (scripts/sync-skills.js --check)...');
execFileSync(process.execPath, [path.join(__dirname, 'sync-skills.js'), '--check'], { stdio: 'inherit' });

const { verifyPublicRepoSanitization } = require('./sync-skills.js');
assert.deepStrictEqual(
  verifyPublicRepoSanitization(),
  [],
  'verifyPublicRepoSanitization must report 0 errors on the clean repository'
);
const mockSanitizationErrors = verifyPublicRepoSanitization({
  dynamicTokens: ['SecretClientRepo'],
  authorEmail: 'dev@corporate-domain.com',
  mockFiles: [
    {
      rel: 'scripts/test-lifecycle.js',
      content: [
        'const ws = "SecretClientRepo";',
        'const uri = "file:///D:/work/app.js";',
        'const ip = "192.168.1.50";',
        'const sid = "a1b2c3d4-e5f6-4789-abcd-ef0123456789";'
      ].join('\n')
    }
  ]
});
assert.strictEqual(
  mockSanitizationErrors.length,
  5,
  `verifyPublicRepoSanitization must catch all 5 synthetic leaks (dynamic project token, drive URI, LAN IP, non-zero UUID, corporate email), got: ${JSON.stringify(mockSanitizationErrors)}`
);
console.log('✓ Public-repo test fixture & git author sanitization gate verified.');

// Verify --help / -h switch across all OKF CLI scripts
console.log('\nVerifying --help / -h switch across all OKF CLI scripts...');
const helpTargets = [
  ['okf-maintain/scripts/maintain.js', ['--help']],
  ['okf-maintain/scripts/maintain.js', ['--prune', '--help']],
  ['okf-maintain/scripts/maintain.js', ['--upgrade', '--help']],
  ['okf-maintain/scripts/prune.js', ['--help']],
  ['okf-maintain/scripts/upgrade.js', ['--help']],
  ['okf-query/scripts/query.js', ['--help']],
  ['okf-lint/scripts/lint.js', ['--help']],
  ['okf-learn/scripts/learn.js', ['--help']],
  ['okf-visualize/scripts/visualize.js', ['--help']],
  ['okf-wayfinder/scripts/wayfinder_taxonomy.js', ['--help']],
  ['okf-maintain/scripts/lib/hook-stop-gate.js', ['--help']],
  ['okf-maintain/scripts/lib/hook-session-start.js', ['--help']],
  ['scripts/check-js.js', ['--help']]
];
for (const [relScript, flagArgs] of helpTargets) {
  const scriptAbs = path.resolve(__dirname, '..', relScript);
  const out = execFileSync(process.execPath, [scriptAbs, ...flagArgs], { encoding: 'utf8' });
  assert.ok(
    out.includes('Usage:') && out.includes('--help'),
    `${relScript} ${flagArgs.join(' ')} must print Usage and --help, got:\n${out}`
  );
}
console.log('✓ All OKF CLI scripts print Usage and exit 0 on --help.');

// Verify install.sh and templates/hooks/pre-commit enforce pure LF line endings, and hook templates are valid JSON
const fsMod = require('fs');
const installShPath = path.resolve(__dirname, '..', 'install.sh');
const installShContent = fsMod.readFileSync(installShPath, 'utf8');
assert.ok(!installShContent.includes('\r\n'), 'install.sh must use LF line endings (no CRLF) for Linux/macOS/WSL compatibility');
const gitattributesPath = path.resolve(__dirname, '..', '.gitattributes');
assert.ok(fsMod.existsSync(gitattributesPath) && fsMod.readFileSync(gitattributesPath, 'utf8').includes('*.sh text eol=lf'), '.gitattributes must enforce LF line endings on *.sh');
const preCommitHookPath = path.resolve(__dirname, '..', 'templates', 'hooks', 'pre-commit');
const preCommitContent = fsMod.readFileSync(preCommitHookPath, 'utf8');
assert.ok(preCommitContent.startsWith('#!/usr/bin/env sh\n'), 'templates/hooks/pre-commit must start with POSIX sh shebang and LF');
assert.ok(!preCommitContent.includes('\r\n'), 'templates/hooks/pre-commit must use pure LF line endings');
const claudeHookParsed = JSON.parse(fsMod.readFileSync(path.resolve(__dirname, '..', 'templates/hooks/claude-settings.hooks.json'), 'utf8'));
assert.ok(claudeHookParsed && claudeHookParsed.hooks && claudeHookParsed.hooks.SessionStart && claudeHookParsed.hooks.PreToolUse && claudeHookParsed.hooks.Stop, 'templates/hooks/claude-settings.hooks.json must define hooks.SessionStart, hooks.PreToolUse, and hooks.Stop');
const agHookParsed = JSON.parse(fsMod.readFileSync(path.resolve(__dirname, '..', 'templates/hooks/antigravity-hooks.json'), 'utf8'));
assert.ok(
  agHookParsed &&
  agHookParsed['okf-enforcement'] &&
  Array.isArray(agHookParsed['okf-enforcement'].SessionStart) &&
  agHookParsed['okf-enforcement'].SessionStart.every(h => typeof h.command === 'string' && !h.hooks) &&
  Array.isArray(agHookParsed['okf-enforcement'].PreToolUse) &&
  Array.isArray(agHookParsed['okf-enforcement'].PreToolUse[0].hooks) &&
  Array.isArray(agHookParsed['okf-enforcement'].Stop) &&
  agHookParsed['okf-enforcement'].Stop.every(h => typeof h.command === 'string' && !h.hooks),
  'templates/hooks/antigravity-hooks.json must use top-level okf-enforcement key with flat SessionStart, grouped PreToolUse, and flat Stop handlers'
);
const hooksInstaller = require('../okf-maintain/scripts/lib/hooks-installer.js');
assert.strictEqual(hooksInstaller.PRE_COMMIT_TEMPLATE, preCommitContent, 'hooks-installer PRE_COMMIT_TEMPLATE must match templates/hooks/pre-commit byte-for-byte');
assert.deepStrictEqual(hooksInstaller.CLAUDE_HOOKS_TEMPLATE, claudeHookParsed, 'hooks-installer CLAUDE_HOOKS_TEMPLATE must match templates/hooks/claude-settings.hooks.json');
assert.deepStrictEqual(hooksInstaller.ANTIGRAVITY_HOOKS_TEMPLATE, agHookParsed, 'hooks-installer ANTIGRAVITY_HOOKS_TEMPLATE must match templates/hooks/antigravity-hooks.json');

const { SHARED_CORE_MODULE_TARGETS, getSuiteVersion, getSteeringTemplateVersion, shouldSyncLocalMirrors, buildSyncedReadmeMd } = require('./sync-skills.js');
assert.strictEqual(shouldSyncLocalMirrors(true, false), false, 'sync-skills --check must skip local gitignored mirrors by default');
assert.strictEqual(shouldSyncLocalMirrors(true, true), true, 'sync-skills --check --include-mirrors must include local mirrors');
assert.strictEqual(shouldSyncLocalMirrors(false, false), true, 'sync-skills write mode must sync local mirrors if present');
const readmePinSample = 'install.ps1 -Ref v1.0.0\nhttps://raw.githubusercontent.com/eloybar/okf-skills/v1.0.0/install.sh | bash -s -- --ref v1.0.0\n';
const readmePinSynced = buildSyncedReadmeMd(readmePinSample, '1.10.0');
assert.ok(readmePinSynced.includes('-Ref v1.10.0') && readmePinSynced.includes('/v1.10.0/install.sh') && readmePinSynced.includes('--ref v1.10.0'), 'buildSyncedReadmeMd must synchronize pinned release tag examples');
const canonicalCoreBuf = fsMod.readFileSync(path.resolve(__dirname, 'lib', 'okf-core.js'));
for (const skill of ['okf-lint', 'okf-maintain', 'okf-query', 'okf-wayfinder', 'okf-learn', 'okf-visualize']) {
  assert.ok(SHARED_CORE_MODULE_TARGETS.includes(`${skill}/scripts/lib/okf-core.js`), `SHARED_CORE_MODULE_TARGETS must include ${skill}`);
}
for (const relTarget of SHARED_CORE_MODULE_TARGETS) {
  const absTarget = path.resolve(__dirname, '..', relTarget);
  assert.ok(fsMod.existsSync(absTarget), `Synced core module missing: ${relTarget}`);
  assert.ok(canonicalCoreBuf.equals(fsMod.readFileSync(absTarget)), `Synced core module out of parity: ${relTarget}`);
}
const canonicalCoreDir = path.resolve(__dirname, 'lib', 'core');
const coreSubfiles = fsMod.readdirSync(canonicalCoreDir).filter(f => f.endsWith('.js')).sort();
assert.ok(coreSubfiles.length >= 6, 'scripts/lib/core must contain modular core files');
for (const skill of ['okf-lint', 'okf-maintain', 'okf-query', 'okf-wayfinder', 'okf-learn', 'okf-visualize']) {
  for (const subfile of coreSubfiles) {
    const srcBuf = fsMod.readFileSync(path.join(canonicalCoreDir, subfile));
    const destPath = path.resolve(__dirname, '..', skill, 'scripts', 'lib', 'core', subfile);
    assert.ok(fsMod.existsSync(destPath), `Synced core submodule missing: ${skill}/scripts/lib/core/${subfile}`);
    assert.ok(srcBuf.equals(fsMod.readFileSync(destPath)), `Synced core submodule out of parity: ${skill}/scripts/lib/core/${subfile}`);
  }
}
assert.strictEqual(typeof okfCore.extractLinks, 'function');
assert.strictEqual(typeof okfCore.resolveMarkdownLinks, 'function');
assert.strictEqual(typeof okfCore.stripCodeFromBody, 'function');
assert.strictEqual(typeof okfCore.extractFootnoteRefs, 'function');
assert.strictEqual(typeof okfCore.walkConceptFiles, 'function');
assert.ok(okfCore.PLANNING_OR_SCRATCH_RE instanceof RegExp, 'PLANNING_OR_SCRATCH_RE must be exported');
assert.ok(okfCore.OS_TEMP_PATH_RE instanceof RegExp, 'OS_TEMP_PATH_RE must be exported');
assert.strictEqual(typeof okfCore.getRepoHeadSha, 'function', 'getRepoHeadSha must remain exported');
assert.deepStrictEqual(
  okfCore.extractLinks('See [Auth](concepts/auth.md#jwt) and `ignore [x](y.md)`'),
  [{ label: 'Auth', target: 'concepts/auth.md' }]
);
assert.deepStrictEqual(
  okfCore.extractFootnoteRefs('---\ntitle: T\n---\nFact[^src1] and `code[^ign]`.\n\n[^src1]: note'),
  ['src1']
);
const syncedRuntimeMeta = require('../okf-query/scripts/lib/core/telemetry.js').detectRuntimeMetadata();
assert.strictEqual(syncedRuntimeMeta.okfVersion, getSuiteVersion(), 'synced core telemetry must detect suite version');
const shellClassifier = require('../okf-learn/scripts/lib/shell-classifier.js');
assert.strictEqual(shellClassifier.isPureOkfShellCommand('node okf-query/scripts/query.js --file src/a.js | Select-String auth'), false, 'shell-classifier must reject piped OKF commands');
assert.strictEqual(shellClassifier.isPureOkfShellCommand('node okf-query/scripts/query.js --search jwt > out.txt'), false, 'shell-classifier must reject redirected OKF commands');
assert.strictEqual(shellClassifier.isPureOkfShellCommand('node okf-lint/scripts/lint.js --drift 2>&1'), true, 'shell-classifier must allow benign stderr redirects (2>&1)');
assert.strictEqual(shellClassifier.isPureOkfShellCommand('node okf-lint/scripts/lint.js --drift 2>/dev/null'), true, 'shell-classifier must allow benign stderr redirects (2>/dev/null)');
const transcriptHelpers = require('../okf-learn/scripts/lib/transcript-helpers.js');
assert.strictEqual(transcriptHelpers.hasConceptCitation('Reviewed docs/okf/log.md for recent entries.'), false, 'hasConceptCitation must exclude docs/okf/log.md');
assert.strictEqual(transcriptHelpers.isUserCorrectionTurn("Don't forget to run npm test before pushing."), false, 'isUserCorrectionTurn must ignore benign reminders');
assert.strictEqual(transcriptHelpers.isUserCorrectionTurn('Actually, keep the original retry backoff rather than changing it.'), true, 'isUserCorrectionTurn must catch polite corrections');
assert.strictEqual(transcriptHelpers.isManualMaintainUserTurn('<command-name>/okf-maintain</command-name>'), true, 'isManualMaintainUserTurn must detect Claude slash command');
assert.strictEqual(transcriptHelpers.isManualMaintainUserTurn('/okf-maintain'), true, 'isManualMaintainUserTurn must detect plain slash command');
assert.strictEqual(transcriptHelpers.isManualMaintainUserTurn('Base directory for this skill: /home/jdoe/.claude/skills/okf-maintain'), false, 'isManualMaintainUserTurn must ignore injected skill body');
assert.strictEqual(okfCore.isBoilerplateFrontierFile('App/Main.Designer.cs'), true);
assert.strictEqual(okfCore.isBoilerplateFrontierFile('src/app.cs'), false);
assert.strictEqual(okfCore.IGNORED_FRONTIER_DIRS.has('conductor'), true);
assert.ok(/^\d+\.\d+\.\d+$/.test(getSuiteVersion()), 'getSuiteVersion must read valid semver from package.json');
assert.ok(/^\d+\.\d+\.\d+$/.test(getSteeringTemplateVersion()), 'getSteeringTemplateVersion must read valid semver from steering.js');
const steeringMod = require('../okf-maintain/scripts/lib/steering.js');
assert.strictEqual(getSteeringTemplateVersion(), steeringMod.TARGET_STEERING_VERSION, 'getSteeringTemplateVersion must match TARGET_STEERING_VERSION in steering.js');
const lintSourceText = fsMod.readFileSync(path.resolve(__dirname, '../okf-lint/scripts/lint.js'), 'utf8');
assert.ok(lintSourceText.includes(`TARGET_STEERING_VERSION = '${getSteeringTemplateVersion()}'`), 'lint.js TARGET_STEERING_VERSION must match getSteeringTemplateVersion()');
assert.ok(lintSourceText.includes(`INSTALLED_VERSION = '${getSuiteVersion()}'`), 'lint.js INSTALLED_VERSION must match getSuiteVersion()');

// Verify okf-query BM25 ranking, Porter-lite stemming, and aliases: support
const queryMod = require('../okf-query/scripts/query.js');
assert.strictEqual(queryMod.stemToken('caching'), queryMod.stemToken('cache'), 'stemToken must align caching -> cache');
assert.strictEqual(queryMod.stemToken('throttling'), queryMod.stemToken('throttle'), 'stemToken must align throttling -> throttle');
assert.strictEqual(queryMod.stemToken('authenticating'), queryMod.stemToken('authentication'), 'stemToken must align authenticating -> authentication');
const bm25Fixtures = [
  {
    relativePath: 'concepts/rate-limit.md',
    frontmatter: {
      title: 'API Quota Guard',
      aliases: ['rate-limiter', 'throttling'],
      description: 'Controls request cache and throttle budgets per tenant.',
      tags: ['gateway']
    },
    body: 'Applies token bucket throttle and response cache eviction.'
  },
  {
    relativePath: 'concepts/generic-service.md',
    frontmatter: {
      title: 'Generic Service',
      description: 'Standard microservice template.',
      tags: ['service']
    },
    body: 'Handles standard HTTP requests and telemetry logging.'
  },
  {
    relativePath: 'concepts/db-migrations.md',
    frontmatter: {
      title: 'Schema Migration Runner',
      description: 'Runs transactional schema migrations safely.',
      tags: ['database']
    },
    body: 'Validates migration checksums before applying SQL changes.'
  }
];
const aliasHits = queryMod.rankSearchMatches(bm25Fixtures, 'rate-limiter');
assert.strictEqual(aliasHits.length, 1, 'rankSearchMatches must match frontmatter aliases:');
assert.strictEqual(aliasHits[0].concept.relativePath, 'concepts/rate-limit.md');
const stemHits = queryMod.rankSearchMatches(bm25Fixtures, 'caching throttled');
assert.strictEqual(stemHits.length, 1, 'rankSearchMatches must rescue morphological variants via stemmed BM25');
assert.strictEqual(stemHits[0].concept.relativePath, 'concepts/rate-limit.md');
const migrationStemHits = queryMod.rankSearchMatches(bm25Fixtures, 'migrating');
assert.strictEqual(migrationStemHits.length, 1, 'rankSearchMatches must rescue single-term morphological variant');
assert.strictEqual(migrationStemHits[0].concept.relativePath, 'concepts/db-migrations.md');

const rankingFixtures = [
  {
    relativePath: 'concepts/api-gateway.md',
    frontmatter: {
      title: 'API Gateway',
      description: 'Edge HTTP routing and per-route rate limiting.',
      tags: ['gateway', 'api', 'rate-limit']
    },
    body: 'Terminates external HTTP traffic and enforces rate limits.'
  },
  {
    relativePath: 'concepts/observability.md',
    frontmatter: {
      title: 'Observability Telemetry',
      description: 'Tracing, logging, and PII redaction rules.',
      tags: ['telemetry', 'logging']
    },
    body: 'Redacts x-api-key headers. Tracks outbound RPC calls, span events, delivery rates, verification failures, and memory queue capacity across services. Prevent burst spikes.'
  },
  {
    relativePath: 'concepts/notify.md',
    frontmatter: {
      title: 'Notification Dispatcher',
      description: 'Outbound webhook delivery queues with retry backoff.',
      tags: ['notifications', 'webhook', 'queue']
    },
    body: 'Outbound delivery queues process failed webhooks with exponential backoff.'
  },
  {
    relativePath: 'concepts/deploy.md',
    frontmatter: {
      title: 'Deploy Playbook',
      description: 'Release automation, blue-green rollout steps, and rollback.',
      tags: ['deployment', 'release']
    },
    body: 'Runs CI checks and rollbacks.'
  }
];

const apiHits = queryMod.rankSearchMatches(rankingFixtures, 'preventing api abuse burst traffic');
assert.strictEqual(apiHits[0].concept.relativePath, 'concepts/api-gateway.md', 'Word-boundary match on api must outrank x-api-key substring bleed');

const notifyHits = queryMod.rankSearchMatches(rankingFixtures, 'outbound event delivery failure queue');
assert.strictEqual(notifyHits[0].concept.relativePath, 'concepts/notify.md', 'Header-matched subsystem doc must outrank scattered body-only matches');

const deployHits = queryMod.rankSearchMatches(rankingFixtures, 'blue green traffic drain abort');
assert.ok(deployHits.length > 0 && deployHits[0].concept.relativePath === 'concepts/deploy.md', 'Hyphenated compound bigram blue-green in description must rescue blue green query');

// Directly exercise hasPureBodyScatterExact: distractor contains all query tokens verbatim in body only
const scatterFixtures = [
  {
    relativePath: 'concepts/scattered-notes.md',
    frontmatter: {
      title: 'Telemetry Notes',
      description: 'Tracing and logging notes.',
      tags: ['telemetry']
    },
    body: 'Tracks outbound RPC calls, span event records, delivery rates, verification failure counts, and memory queue capacity.'
  },
  {
    relativePath: 'concepts/webhook-queue.md',
    frontmatter: {
      title: 'Webhook Queue',
      description: 'Outbound delivery queue with event retries.',
      tags: ['webhook', 'queue', 'delivery']
    },
    body: 'Processes outbound delivery retries.'
  }
];
const scatterHits = queryMod.rankSearchMatches(scatterFixtures, 'outbound event delivery failure queue');
assert.strictEqual(scatterHits[0].concept.relativePath, 'concepts/webhook-queue.md', 'Strong header-matched partial must beat full scattered body-only exactAndFullMatches entry');

// Directly isolate the hyphenated bigram rescue loop: 3-char tokens skip single-token headerRescue (tok.length >= 4)
const bigramFixtures = [
  {
    relativePath: 'concepts/release-guide.md',
    frontmatter: {
      title: 'Release Guide',
      description: 'Emergency hot-fix patching runbook.',
      tags: ['ops']
    },
    body: 'Follow verification steps.'
  },
  {
    relativePath: 'concepts/metrics-guide.md',
    frontmatter: {
      title: 'Metrics Guide',
      description: 'Collects latency charts.',
      tags: ['metrics']
    },
    body: 'Stores dashboard history.'
  }
];
const hotFixHits = queryMod.rankSearchMatches(bigramFixtures, 'hot fix schema purge window');
assert.strictEqual(hotFixHits.length, 1, 'Only hyphenated bigram hot-fix should rescue release-guide.md');
assert.strictEqual(hotFixHits[0].concept.relativePath, 'concepts/release-guide.md', '3-char hyphenated bigram hot-fix in description must rescue hot fix query');

const parsedLog = queryMod.parseLogSections('# Log\n\n## 2026-08-01\n- Older entry\n\n## 2026-10-15\n- Newer entry\n  continued detail\n');
assert.strictEqual(parsedLog.length, 2, 'parseLogSections must extract dated log sections');
assert.strictEqual(parsedLog[0].date, '2026-10-15', 'parseLogSections must return newest date first');
assert.ok(parsedLog[0].entries[0].includes('continued detail'), 'parseLogSections must preserve indented continuation lines');

// Verify shared resolveWorkspaceAndBundle across flag/positional modes
const osMod = require('os');
const tmpResolveRoot = fsMod.mkdtempSync(path.join(osMod.tmpdir(), 'okf-resolve-test-'));
try {
  const pkgDocsBundle = path.join(tmpResolveRoot, 'subpkg', 'docs', 'okf');
  const pkgRootBundle = path.join(tmpResolveRoot, 'legacy', 'okf');
  fsMod.mkdirSync(pkgDocsBundle, { recursive: true });
  fsMod.mkdirSync(pkgRootBundle, { recursive: true });
  fsMod.writeFileSync(path.join(pkgDocsBundle, 'index.md'), '---\nokf_version: 0.2\n---\n', 'utf8');
  fsMod.writeFileSync(path.join(pkgRootBundle, 'index.md'), '---\nokf_version: 0.2\n---\n', 'utf8');

  const rSub = okfCore.resolveWorkspaceAndBundle(['subpkg'], { cwd: tmpResolveRoot });
  assert.strictEqual(rSub.bundleRoot, pkgDocsBundle);
  assert.strictEqual(rSub.workspaceRoot, path.join(tmpResolveRoot, 'subpkg'));

  const rDir = okfCore.resolveWorkspaceAndBundle(['--dir', pkgRootBundle], {
    cwd: tmpResolveRoot,
    flags: ['--bundle', '--dir'],
    allowPositional: false
  });
  assert.strictEqual(rDir.bundleRoot, pkgRootBundle);
  assert.strictEqual(rDir.workspaceRoot, path.join(tmpResolveRoot, 'legacy'));

  const rDisabledPos = okfCore.resolveWorkspaceAndBundle(['--verify', 'concepts/svc.md'], {
    cwd: tmpResolveRoot,
    positionalDisabledFlags: ['--verify']
  });
  assert.strictEqual(rDisabledPos.workspaceRoot, tmpResolveRoot);

  const rFlagSkip = okfCore.resolveWorkspaceAndBundle(['--telemetry', 'tel.jsonl', 'legacy'], {
    cwd: tmpResolveRoot,
    valueFlags: ['--bundle', '--telemetry']
  });
  assert.strictEqual(rFlagSkip.bundleRoot, pkgRootBundle);
} finally {
  fsMod.rmSync(tmpResolveRoot, { recursive: true, force: true });
}

// Verify okf-visualize inline script escaping and SRI attributes
const vizMod = require('../okf-visualize/scripts/visualize.js');
const escapedPayload = vizMod.serializeForInlineScript({
  body: '</script><script>alert(1)</script><!--x-->\u2028\u2029&'
});
assert.ok(!escapedPayload.includes('</script>'), 'serializeForInlineScript must escape </script>');
assert.ok(!escapedPayload.includes('<!--'), 'serializeForInlineScript must escape <!--');
assert.ok(escapedPayload.includes('\\u003c/script\\u003e'), 'serializeForInlineScript must encode < and >');
assert.ok(escapedPayload.includes('\\u0026'), 'serializeForInlineScript must encode &');
assert.ok(escapedPayload.includes('\\u2028') && escapedPayload.includes('\\u2029'), 'serializeForInlineScript must escape JS line separators');

const vizHtmlTpl = fsMod.readFileSync(path.resolve(__dirname, '..', 'okf-visualize', 'templates', 'viz.html'), 'utf8');
assert.ok(vizHtmlTpl.includes('integrity="sha384-'), 'viz.html CDN script tags must carry SRI integrity hashes');
assert.ok(vizHtmlTpl.includes('crossorigin="anonymous"'), 'viz.html CDN script tags must set crossorigin="anonymous"');
assert.ok(vizHtmlTpl.includes('Content-Security-Policy'), 'viz.html must carry Content-Security-Policy meta tag');
assert.ok(vizHtmlTpl.includes('id="okf-bundle-payload" type="application/json"'), 'viz.html must embed bundle data via application/json script');

// Verify getFlagValue and debugLog in okf-core
assert.strictEqual(okfCore.getFlagValue(['--bundle', 'docs/okf'], '--bundle'), 'docs/okf');
assert.strictEqual(okfCore.getFlagValue(['--bundle'], '--bundle', 'fallback'), 'fallback');
const prevOkfDebug = process.env.OKF_DEBUG;
const debugLines = [];
const origStderrWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = (chunk, ...rest) => {
  debugLines.push(String(chunk));
  return true;
};
try {
  process.env.OKF_DEBUG = '0';
  okfCore.debugLog('unit-test', new Error('hidden error'));
  assert.strictEqual(debugLines.length, 0, 'debugLog must stay silent when OKF_DEBUG !== 1');
  process.env.OKF_DEBUG = '1';
  okfCore.debugLog('unit-test', new Error('visible error'));
  assert.ok(debugLines.some(l => l.includes('[okf-debug:unit-test] visible error')), 'debugLog must write to stderr when OKF_DEBUG=1');
} finally {
  process.stderr.write = origStderrWrite;
  if (prevOkfDebug === undefined) delete process.env.OKF_DEBUG;
  else process.env.OKF_DEBUG = prevOkfDebug;
}

// Verify viz.js pure client sanitization helpers (isSafeHref + sanitizeRenderedHtml)
const vizClient = require('../okf-visualize/static/viz.js');
assert.strictEqual(vizClient.isSafeHref('https://example.com/docs'), true);
assert.strictEqual(vizClient.isSafeHref('bigquery://proj.ds.tbl'), true);
assert.strictEqual(vizClient.isSafeHref('src/app.js'), true);
assert.strictEqual(vizClient.isSafeHref('javascript:alert(1)'), false);
assert.strictEqual(vizClient.isSafeHref('  java\nscript:alert(1)'), false);
assert.strictEqual(vizClient.isSafeHref('vbscript:msgbox(1)'), false);
assert.strictEqual(vizClient.isSafeHref('data:text/html,<script>alert(1)</script>'), false);

// Lightweight DOM template stub to verify sanitizeRenderedHtml strips active elements, on* attrs, and unsafe URIs
const stubNodes = [
  { tagName: 'SCRIPT', removed: false, attributes: [], remove() { this.removed = true; }, removeAttribute() {} },
  { tagName: 'IFRAME', removed: false, attributes: [{ name: 'srcdoc', value: '<p>x</p>' }], remove() { this.removed = true; }, removeAttribute() {} },
  {
    tagName: 'IMG',
    removed: false,
    attributes: [
      { name: 'src', value: 'https://example.com/logo.png' },
      { name: 'onerror', value: 'alert(1)' }
    ],
    remove() { this.removed = true; },
    removeAttribute(attrName) { this.attributes = this.attributes.filter(a => a.name !== attrName); }
  },
  {
    tagName: 'A',
    removed: false,
    attributes: [{ name: 'href', value: 'javascript:alert(2)' }],
    remove() { this.removed = true; },
    removeAttribute(attrName) { this.attributes = this.attributes.filter(a => a.name !== attrName); }
  }
];
const mockDoc = {
  createElement(tag) {
    assert.strictEqual(tag, 'template');
    return {
      _innerHTML: '',
      content: { querySelectorAll: () => stubNodes },
      set innerHTML(v) { this._innerHTML = v; },
      get innerHTML() {
        return stubNodes
          .filter(n => !n.removed)
          .map(n => `<${n.tagName.toLowerCase()} ${n.attributes.map(a => `${a.name}="${a.value}"`).join(' ')}>`)
          .join('');
      }
    };
  }
};
const sanitizedOut = vizClient.sanitizeRenderedHtml('<script>1</script><img src="https://example.com/logo.png" onerror="alert(1)"><a href="javascript:alert(2)">bad</a>', mockDoc);
assert.strictEqual(stubNodes[0].removed, true, 'sanitizeRenderedHtml must remove <script>');
assert.strictEqual(stubNodes[1].removed, true, 'sanitizeRenderedHtml must remove <iframe>');
assert.ok(!sanitizedOut.includes('onerror'), 'sanitizeRenderedHtml must strip on* event handlers');
assert.ok(!sanitizedOut.includes('javascript:'), 'sanitizeRenderedHtml must strip javascript: hrefs');
assert.ok(sanitizedOut.includes('https://example.com/logo.png'), 'sanitizeRenderedHtml must preserve safe img src');

console.log('✓ install.sh, hook templates (LF + JSON), shared-core/version sync, and BM25/stemming/aliases verified.');

console.log('\n======================================');
console.log('🎉 ALL PARSER UNIT TESTS PASSED SUCCESSFULLY!');
console.log('======================================');
