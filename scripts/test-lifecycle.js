const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const assert = require('assert').strict;
const SUITE_VERSION = require('../package.json').version;
const STEERING_VERSION = require('../okf-maintain/scripts/lib/steering.js').TARGET_STEERING_VERSION;

// 1. Setup temporary sandbox
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-lifecycle-test-'));
console.log(`Setting up sandbox workspace: ${tempDir}`);

// Copy scripts to sandbox
const scripts = {
  taxonomy: path.resolve(__dirname, '../okf-wayfinder/scripts/wayfinder_taxonomy.js'),
  lint: path.resolve(__dirname, '../okf-lint/scripts/lint.js'),
  maintain: path.resolve(__dirname, '../okf-maintain/scripts/maintain.js'),
  query: path.resolve(__dirname, '../okf-query/scripts/query.js'),
  visualize: path.resolve(__dirname, '../okf-visualize/scripts/visualize.js'),
  upgrade: path.resolve(__dirname, '../okf-maintain/scripts/upgrade.js'),
  prune: path.resolve(__dirname, '../okf-maintain/scripts/prune.js'),
  learn: path.resolve(__dirname, '../okf-learn/scripts/learn.js')
};

// Initialize Git inside the sandbox (needed for drift checks)
execSync('git init', { cwd: tempDir, stdio: 'ignore' });
execSync('git config user.name "Test Bot"', { cwd: tempDir, stdio: 'ignore' });
execSync('git config user.email "bot@test.com"', { cwd: tempDir, stdio: 'ignore' });

try {
  // === STEP 1: INITIALIZE BUNDLE ===
  console.log('Step 1: Initializing OKF bundle...');
  const bundleRoot = path.join(tempDir, 'docs', 'okf');
  fs.mkdirSync(bundleRoot, { recursive: true });
  fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
  fs.writeFileSync(path.join(bundleRoot, 'index.md'), '# Index\n\n## Concepts and Skills\n');
  fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n\nNewest changes recorded chronologically.\n');
  
  // Commit the initial bundle so git history has a base
  execSync('git add . && git commit -m "chore: bootstrap OKF"', { cwd: tempDir, stdio: 'ignore' });

  // === STEP 2: SCENARIO: CREATE UNDOCUMENTED CODE ===
  console.log('Step 2: Adding new code file and checking frontier...');
  const mockCodeFile = path.join(tempDir, 'src', 'auth.js');
  fs.mkdirSync(path.dirname(mockCodeFile), { recursive: true });
  fs.writeFileSync(mockCodeFile, 'function login() { return true; }');

  // Run taxonomy script to detect frontier
  const taxOutput = JSON.parse(execSync(`node "${scripts.taxonomy}"`, { cwd: tempDir }).toString());
  assert.ok(taxOutput.frontier.some(f => f.path === 'src/auth.js'), 'Frontier should detect src/auth.js as undocumented');
  console.log('✓ Frontier correctly detected the undocumented file.');

  // === STEP 3: CREATE CONCEPT MAP ===
  console.log('Step 3: Documenting the new concept...');
  const conceptFile = path.join(bundleRoot, 'concepts', 'auth.md');
  const nowISO = new Date(Date.now() - 10000).toISOString();
  fs.writeFileSync(conceptFile, `---
type: Concept
title: User Authentication
description: Core user authentication logic.
resource: file:///${mockCodeFile.replace(/\\/g, '/')}
tags: [security, auth]
timestamp: ${nowISO}
---

Authentication uses JWT tokens...
`);
  // Commit both files (backdated 10s so Step 5 code mutation is strictly newer without sleeping)
  execSync('git add . && git commit -m "feat: introduce authentication"', {
    cwd: tempDir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: nowISO, GIT_COMMITTER_DATE: nowISO }
  });

  // === STEP 4: RETRIEVE CONTEXT (QUERY) ===
  console.log('Step 4: Querying for concept context...');
  const queryResult = execSync(`node "${scripts.query}" --file "src/auth.js"`, { cwd: tempDir }).toString();
  assert.ok(queryResult.includes('User Authentication'), 'Query script should retrieve the auth concept file matching the resource path');
  const querySubsystemResult = execSync(`node "${scripts.query}" --file "src/auth_helper.js"`, { cwd: tempDir }).toString();
  assert.ok(querySubsystemResult.includes('User Authentication'), 'Query script should match concept via enclosing directory');
  console.log('✓ Context query retrieved correct matching concept.');

  // === STEP 5: MUTATE CODE (TRIGGER DRIFT) ===
  console.log('Step 5: Modifying resource code to trigger concept drift...');
  fs.writeFileSync(mockCodeFile, 'function login() { return false; } // Updated logic');
  execSync('git add . && git commit -m "fix: change login default"', { cwd: tempDir, stdio: 'ignore' });

  // Run lint --drift (should warn about drift)
  const lintOutput = execSync(`node "${scripts.lint}" --drift`, { cwd: tempDir }).toString();
  assert.ok(lintOutput.includes('Warning: Concept drift detected'), 'Linter should warn that src/auth.js is newer than concept timestamp');
  console.log('✓ Linter successfully detected concept-resource drift.');

  // === STEP 6: AUTO-UPKEEP (MAINTAIN) ===
  console.log('Step 6: Testing okf-maintain CLI script...');
  
  // 6a. Check mode detects drift
  try {
    execSync(`node "${scripts.maintain}" --check`, { cwd: tempDir, stdio: 'pipe' });
    assert.fail('okf-maintain --check should have failed when drift is present');
  } catch (e) {
    if (e.name === 'AssertionError') throw e;
    console.log('✓ okf-maintain --check correctly reported drift.');
  }

  // 6b. Rubber-stamp drift guard blocks silent timestamp bump when concept prose was not edited
  const blockedSyncOut = execSync(`node "${scripts.maintain}"`, { cwd: tempDir }).toString();
  assert.ok(blockedSyncOut.includes('[OKF Drift Guard]'), 'okf-maintain should warn via [OKF Drift Guard] when drifted concept was not edited');
  const blockedLintJson = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.ok(blockedLintJson.driftCount > 0, 'Unedited drifted concept must remain drifted until edited or acknowledged');
  console.log('✓ okf-maintain [OKF Drift Guard] blocked silent rubber-stamp on unedited drifted concept.');

  // 6b-ii. Explicit --ack-no-doc-change resolves drift and records reason in log.md
  execSync(`node "${scripts.maintain}" --ack-no-doc-change --ack-reason "refactor only"`, { cwd: tempDir, stdio: 'ignore' });
  const logAfterAck = fs.readFileSync(path.join(bundleRoot, 'log.md'), 'utf8');
  assert.ok(logAfterAck.includes('--ack-no-doc-change: refactor only'), 'log.md must record --ack-no-doc-change acknowledgement and reason');
  console.log('✓ okf-maintain --ack-no-doc-change resolved drift and logged explicit acknowledgement.');

  // 6c. Verify multi-agent steering notice audit & auto-sync
  const mockClaudeFile = path.join(tempDir, 'CLAUDE.md');
  const mockCursorFile = path.join(tempDir, '.cursorrules');
  const mockWindsurfFile = path.join(tempDir, '.windsurfrules');

  fs.writeFileSync(mockClaudeFile, '# Claude Project\n\n## Knowledge Bundle / OKF\nOld steering notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n');
  fs.writeFileSync(mockCursorFile, '# Cursor Rules\n\n## Knowledge Bundle / OKF\nOld cursor steering notice.\n\n<!-- okf-steering-version: 1.3.0 -->\n');
  fs.writeFileSync(mockWindsurfFile, '# Windsurf Rules\nNon-OKF rules content here.\n');

  // maintain --check should detect outdated steering in both files
  try {
    execSync(`node "${scripts.maintain}" --check --json`, { cwd: tempDir, stdio: 'pipe' });
    assert.fail('maintain --check should have failed when outdated steering files are present');
  } catch (e) {
    if (e.name === 'AssertionError') throw e;
    const checkJson = JSON.parse(e.stdout.toString());
    assert.ok(checkJson.outdatedSteering.includes('CLAUDE.md'), 'Outdated steering should include CLAUDE.md');
    assert.ok(checkJson.outdatedSteering.includes('.cursorrules'), 'Outdated steering should include .cursorrules');
    assert.ok(!checkJson.outdatedSteering.includes('.windsurfrules'), 'Unrelated .windsurfrules should not be flagged');
    console.log('✓ okf-maintain --check correctly caught multiple outdated steering notices and ignored non-OKF files.');
  }

  // lint should also flag both files
  const lintPre = JSON.parse(execSync(`node "${scripts.lint}" --json`, { cwd: tempDir }).toString());
  assert.ok(lintPre.warnings.some(w => w.includes('[CLAUDE.md] Warning: Steering notice')), 'Linter should warn on CLAUDE.md');
  assert.ok(lintPre.warnings.some(w => w.includes('[.cursorrules] Warning: Steering notice')), 'Linter should warn on .cursorrules');
  console.log('✓ okf-lint correctly audited multiple steering files.');

  // Default maintain (without --sync-steering) must NOT overwrite committed steering files
  const defaultSyncJson = JSON.parse(execSync(`node "${scripts.maintain}" --json`, { cwd: tempDir }).toString());
  assert.ok(Array.isArray(defaultSyncJson.outdatedSteering) && defaultSyncJson.outdatedSteering.includes('CLAUDE.md'), 'Default maintain must report outdatedSteering without mutating');
  assert.ok(fs.readFileSync(mockClaudeFile, 'utf8').includes('Old steering notice.'), 'Default maintain must leave CLAUDE.md untouched without --sync-steering');
  assert.ok(fs.readFileSync(mockCursorFile, 'utf8').includes('Old cursor steering notice.'), 'Default maintain must leave .cursorrules untouched without --sync-steering');

  // maintain --sync-steering should update both files when explicitly requested
  execSync(`node "${scripts.maintain}" --sync-steering`, { cwd: tempDir, stdio: 'ignore' });
  const patchedClaudeContent = fs.readFileSync(mockClaudeFile, 'utf8');
  assert.ok(patchedClaudeContent.includes(`<!-- okf-steering-version: ${STEERING_VERSION} -->`), `maintain.js should bump CLAUDE.md steering tag to ${STEERING_VERSION}`);
  assert.ok(patchedClaudeContent.includes('Semantic Concept & Source Binding Upkeep'), 'maintain.js should inject Step 1 Semantic Concept & Source Binding Upkeep in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('Model-Tier Routing'), 'maintain.js should inject Model-Tier Routing in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('Pre-Work Grounding Gate'), 'maintain.js should inject Pre-Work Gate in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('Pre-Completion Verification Gate'), 'maintain.js should inject Pre-Completion Gate in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('Skip `--drift` on pure read-only Q&A'), 'maintain.js should scope --drift away from pure read-only Q&A in CLAUDE.md');
  assert.ok(!patchedClaudeContent.includes('At session start, run'), 'maintain.js should remove unconditional session-start --drift mandate in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('pass `--viz` to rebuild `viz.html`'), 'maintain.js should clarify --viz in CLAUDE.md');
  assert.ok(patchedClaudeContent.includes('except outdated steering notices awaiting user approval for `--sync-steering`'), 'maintain.js steering template must exempt outdated steering notices awaiting approval from the 0-warning completion gate');

  const patchedCursorContent = fs.readFileSync(mockCursorFile, 'utf8');
  assert.ok(patchedCursorContent.includes(`<!-- okf-steering-version: ${STEERING_VERSION} -->`), `maintain.js should bump .cursorrules steering tag to ${STEERING_VERSION}`);
  assert.ok(patchedCursorContent.includes('Semantic Concept & Source Binding Upkeep'), 'maintain.js should inject Step 1 Semantic Concept & Source Binding Upkeep in .cursorrules');
  assert.ok(patchedCursorContent.includes('Model-Tier Routing'), 'maintain.js should inject Model-Tier Routing in .cursorrules');
  assert.ok(patchedCursorContent.includes('Pre-Work Grounding Gate'), 'maintain.js should inject Pre-Work Gate in .cursorrules');
  assert.ok(patchedCursorContent.includes('Pre-Completion Verification Gate'), 'maintain.js should inject Pre-Completion Gate in .cursorrules');
  assert.ok(patchedCursorContent.includes('Skip `--drift` on pure read-only Q&A'), 'maintain.js should scope --drift away from pure read-only Q&A in .cursorrules');

  const windsurfContent = fs.readFileSync(mockWindsurfFile, 'utf8');
  assert.strictEqual(windsurfContent, '# Windsurf Rules\nNon-OKF rules content here.\n', 'Non-OKF steering file should remain untouched');
  console.log('✓ okf-maintain --sync automatically auto-healed multiple steering notices without altering non-OKF files.');

  fs.unlinkSync(mockClaudeFile);
  fs.unlinkSync(mockCursorFile);
  fs.unlinkSync(mockWindsurfFile);

  // === STEP 7: LINT VERIFICATION ===
  console.log('Step 7: Verifying linter clears after upkeep via --json...');
  const lintJsonOutput = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.equal(lintJsonOutput.success, true, 'Linter should report success: true');
  assert.equal(lintJsonOutput.driftCount, 0, 'Linter should report driftCount: 0');
  console.log('✓ Linter successfully verified with --json and passed after upkeep.');

  // === STEP 8: VISUALIZATION ===
  console.log('Step 8: Generating visualization...');
  assert.ok(!fs.existsSync(path.join(bundleRoot, 'viz.html')), 'okf-maintain should NOT create viz.html unless --viz or okf-visualize is called');
  execSync(`node "${scripts.visualize}" --bundle "${bundleRoot}"`, { cwd: tempDir });
  assert.ok(fs.existsSync(path.join(bundleRoot, 'viz.html')), 'viz.html should be created');
  console.log('✓ Visualization HTML generated successfully.');

  // === STEP 9: TEST OKF v0.2 FEATURES ===
  console.log('Step 9: Testing OKF v0.2 specification ingestion...');

  // 9a. Create v2 mock code file
  const mockV2CodeFile = path.join(tempDir, 'src', 'v2_code.js');
  fs.writeFileSync(mockV2CodeFile, 'console.log("v2 code");');

  // 9b. Create v2 concept using generated.at and sources
  const v2ConceptFile = path.join(bundleRoot, 'concepts', 'v2_concept.md');
  const v2InitISO = new Date(Date.now() - 50000).toISOString(); // 50 seconds ago
  fs.writeFileSync(v2ConceptFile, `---
type: Concept
title: V2 User Authentication
description: V2 authentication logic using sources.
status: stable
stale_after: 2030-01-01
resource: file:///${mockV2CodeFile.replace(/\\/g, '/')}
generated:
  by: human:bob
  at: ${v2InitISO}
sources:
  - id: v2code
    resource: file:///${mockV2CodeFile.replace(/\\/g, '/')}
    title: V2 Code Source
    author: human:bob
---

V2 authentication description.
`);

  // Commit these (backdated to v2InitISO so Step 9d code mutation is strictly newer without sleeping)
  execSync('git add . && git commit -m "feat: add v2 auth concept and code"', {
    cwd: tempDir,
    stdio: 'ignore',
    env: { ...process.env, GIT_AUTHOR_DATE: v2InitISO, GIT_COMMITTER_DATE: v2InitISO }
  });

  // 9c. Verify okf-query resolves via sources resource list
  const queryV2Result = execSync(`node "${scripts.query}" --file "src/v2_code.js"`, { cwd: tempDir }).toString();
  assert.ok(queryV2Result.includes('V2 User Authentication'), 'Query script should match concept via source resource path');
  console.log('✓ Query successfully resolved concept via sources.resource.');

  // 9d. Modify v2 code to trigger drift comparing against generated.at
  fs.writeFileSync(mockV2CodeFile, 'console.log("v2 code updated");');
  execSync('git add . && git commit -m "fix: update v2 code"', { cwd: tempDir, stdio: 'ignore' });

  const lintV2Output = execSync(`node "${scripts.lint}" --drift`, { cwd: tempDir }).toString();
  assert.ok(lintV2Output.includes('Warning: Concept drift detected'), 'Linter should detect drift using generated.at fallback');
  console.log('✓ Linter successfully detected drift using generated.at.');

  // 9d-2. Test stale_after validation
  const staleTestFile = path.join(bundleRoot, 'concepts', 'stale_test.md');
  fs.writeFileSync(staleTestFile, `---
type: Concept
title: Stale Concept Test
stale_after: 2020-01-01T00:00:00Z
generated:
  by: human:tester
  at: 2020-01-01T00:00:00Z
---

This concept is expired.
`);
  const staleLintJson = JSON.parse(execSync(`node "${scripts.lint}" --json`, { cwd: tempDir }).toString());
  assert.ok(staleLintJson.staleCount > 0, 'Linter should report stale concepts');
  console.log('✓ Linter successfully flagged expired concept via stale_after.');
  fs.unlinkSync(staleTestFile);

  // 9e. Create Attested Computation concept and verify dependency validation
  const attestedConceptFile = path.join(bundleRoot, 'concepts', 'attested.md');
  fs.writeFileSync(attestedConceptFile, `---
type: Attested Computation
title: Sanctioned Calculation
runtime: bigquery
computation: file:///src/attested_comp.sql
executor:
  resource: file:///src/run-executor.js
  receipt: [job_id]
attester:
  resource: file:///src/run-attester.js
---
`);

  // Running the linter now should throw errors because the referenced script files do not exist
  try {
    execSync(`node "${scripts.lint}"`, { cwd: tempDir, stdio: 'pipe' });
    assert.fail('Linter should have failed due to missing Attested Computation resource files');
  } catch (e) {
    if (e.name === 'AssertionError') throw e;
    const stdoutStr = e.stdout ? e.stdout.toString() : '';
    const stderrStr = e.stderr ? e.stderr.toString() : '';
    const errOutput = stdoutStr + stderrStr;
    assert.ok(errOutput.includes('Error: Attested Computation'), 'Should report missing Attested Computation dependencies');
    console.log('✓ Linter successfully caught missing Attested Computation script dependencies.');
  }

  // Write mock dependency files so the linter succeeds
  fs.writeFileSync(path.join(tempDir, 'src', 'attested_comp.sql'), 'SELECT 1;');
  fs.writeFileSync(path.join(tempDir, 'src', 'run-executor.js'), 'console.log("exec");');
  fs.writeFileSync(path.join(tempDir, 'src', 'run-attester.js'), 'console.log("attest");');

  // Verify linter now succeeds
  const lintV2SuccessOutput = execSync(`node "${scripts.lint}"`, { cwd: tempDir }).toString();
  assert.ok(lintV2SuccessOutput.includes('OKF Linting Passed Successfully!'), 'Linter should pass once Attested Computation dependencies exist');
  console.log('✓ Linter successfully passed with resolved Attested Computation dependencies.');

  // Run visualization generation once more with v0.2 concepts
  execSync(`node "${scripts.visualize}" --bundle "${bundleRoot}"`, { cwd: tempDir });
  assert.ok(fs.existsSync(path.join(bundleRoot, 'viz.html')), 'viz.html should be successfully created');
  console.log('✓ Visualizer successfully executed with v0.2 concepts.');

  // === STEP 10: TEST OKF UPGRADE AUTO-FIX BARE LINKS ===
  console.log('Step 10: Testing OKF Upgrade auto-fixing of bare link labels...');

  // 10a. Create target concept with a title
  const targetConceptFile = path.join(bundleRoot, 'concepts', 'target_for_link.md');
  fs.writeFileSync(targetConceptFile, `---
type: Concept
title: Target Concept Display Title
description: A concept that other concepts link to.
timestamp: 2026-08-03T23:18:00Z
---

Body of target.
`);

  // 10b. Create a source concept with bare links in the body
  const sourceConceptFile = path.join(bundleRoot, 'concepts', 'source_with_links.md');
  fs.writeFileSync(sourceConceptFile, `---
type: Concept
title: Source Concept
description: A concept containing bare links.
timestamp: 2026-08-03T23:18:00Z
---

Here is a bare link to [target_for_link.md](/concepts/target_for_link.md) and a relative one [target_for_link.md](target_for_link.md).
And one inside a code block which should NOT be touched:
\`\`\`markdown
[target_for_link.md](/concepts/target_for_link.md)
\`\`\`
`);

  // 10c. Run okf-upgrade on the temp directory
  execSync(`node "${scripts.upgrade}"`, { cwd: tempDir, stdio: 'ignore' });

  // 10d. Verify the links were correctly updated
  const upgradedContent = fs.readFileSync(sourceConceptFile, 'utf8');
  assert.ok(upgradedContent.includes('[Target Concept Display Title](/concepts/target_for_link.md)'), 'Upgrade should fix bare absolute link');
  assert.ok(upgradedContent.includes('[Target Concept Display Title](target_for_link.md)'), 'Upgrade should fix bare relative link');
  assert.ok(upgradedContent.includes('\n[target_for_link.md](/concepts/target_for_link.md)\n'), 'Upgrade should NOT modify links inside code blocks');
  // === STEP 11: TEST ACTOR & LOG NORMALIZATION, LINK TOLERANCE, AND IDEMPOTENCY ===
  console.log('Step 11: Testing OKF v0.2 actor normalization, log.md normalization, and link tolerance...');

  // 11a. Create concept with agent: prefix
  const actorTestFile = path.join(bundleRoot, 'concepts', 'actor_test.md');
  fs.writeFileSync(actorTestFile, `---
type: Concept
title: Actor Normalization Test
generated:
  by: agent:Antigravity/3.5-Flash
  at: 2026-08-01T00:00:00Z
verified:
  - by: agent:test-bot/1.0
    at: 2026-08-02T00:00:00Z
---

Testing actor format.
`);

  // 11b. Write non-normalized headings in log.md
  const logFile = path.join(bundleRoot, 'log.md');
  fs.writeFileSync(logFile, `# Change Log

## 2026-08-24T20:08:00Z
- Entry one

## 2026-08-24T18:00:00Z
- Entry two
`);

  // 11c. Add concept with a broken link to test tolerance (§6.1)
  const brokenLinkFile = path.join(bundleRoot, 'concepts', 'broken_link_test.md');
  fs.writeFileSync(brokenLinkFile, `---
type: Concept
title: Broken Link Concept
generated:
  by: human:tester
  at: 2026-08-01T00:00:00Z
---

Here is a forward-looking link to [Future Concept](/concepts/nonexistent.md).
`);

  // Lint should pass without --strict-links (broken link is a warning, not an error)
  const lintPermissiveOutput = execSync(`node "${scripts.lint}"`, { cwd: tempDir }).toString();
  assert.ok(lintPermissiveOutput.includes('OKF Linting Passed Successfully!'), 'Linting should pass by default when broken links exist');
  assert.ok(lintPermissiveOutput.includes('Warning: Broken concept link to'), 'Broken link should be reported as warning');
  assert.ok(lintPermissiveOutput.includes('Warning: Log date heading'), 'Non-standard log heading should be flagged as warning');
  assert.ok(lintPermissiveOutput.includes('Warning: \'generated.by\' uses non-standard'), 'Non-standard actor should be flagged as warning');
  console.log('✓ Linter properly tolerated broken link and reported warnings for unnormalized actors and log headings.');

  // Lint should fail with --strict-links
  try {
    execSync(`node "${scripts.lint}" --strict-links`, { cwd: tempDir, stdio: 'pipe' });
    assert.fail('Linter should have failed with --strict-links');
  } catch (e) {
    if (e.name === 'AssertionError') throw e;
    console.log('✓ Linter failed as expected when run with --strict-links.');
  }

  // 11d. Run okf-upgrade to normalize actors and log.md
  execSync(`node "${scripts.upgrade}"`, { cwd: tempDir, stdio: 'ignore' });

  // Verify actor was normalized (agent: prefix removed)
  const normalizedActorContent = fs.readFileSync(actorTestFile, 'utf8');
  assert.ok(normalizedActorContent.includes('by: Antigravity/3.5-Flash'), 'Upgrade should strip agent: prefix from generated.by');
  assert.ok(normalizedActorContent.includes('by: test-bot/1.0'), 'Upgrade should strip agent: prefix from verified.by');
  console.log('✓ Actor format normalized to <producer>/<version>.');

  // Verify log.md was normalized to YYYY-MM-DD and merged
  const normalizedLogContent = fs.readFileSync(logFile, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(normalizedLogContent.includes('## 2026-08-24\n- Entry one\n\n- Entry two'), 'Log headings should be normalized and merged under YYYY-MM-DD');
  console.log('✓ Log file normalized to standard YYYY-MM-DD headings.');

  // Clean up the broken link concept before final verification
  fs.unlinkSync(brokenLinkFile);

  // 11e. Verify idempotency: running okf-upgrade again should produce 0 modifications
  const secondUpgradeOutput = execSync(`node "${scripts.upgrade}"`, { cwd: tempDir }).toString();
  assert.ok(secondUpgradeOutput.includes('Concepts modified: 0'), 'Second run of upgrade should modify 0 concepts');
  assert.ok(secondUpgradeOutput.includes('Logs normalized:   0'), 'Second run of upgrade should normalize 0 logs');
  console.log('✓ okf-upgrade verified strictly idempotent on compliant bundle.');

  // === STEP 12: TEST OKF PRUNE (LIFECYCLE GARBAGE COLLECTION) ===
  console.log('Step 12: Testing OKF Prune (lifecycle garbage collection & archiving)...');

  // 12a. Create candidate concepts for pruning: stale, deprecated, ghost, orphan
  const stalePruneFile = path.join(bundleRoot, 'concepts', 'stale_prune.md');
  fs.writeFileSync(stalePruneFile, `---
type: Concept
title: Stale Concept
stale_after: 2020-01-01T00:00:00Z
generated:
  by: human:tester
  at: 2019-12-01T00:00:00Z
---
Expired concept content.
`);

  const deprecatedPruneFile = path.join(bundleRoot, 'concepts', 'deprecated_prune.md');
  fs.writeFileSync(deprecatedPruneFile, `---
type: Concept
title: Deprecated Feature
status: deprecated
generated:
  by: human:tester
  at: 2026-01-01T00:00:00Z
---
Deprecated feature documentation.
`);

  const ghostPruneFile = path.join(bundleRoot, 'concepts', 'ghost_prune.md');
  fs.writeFileSync(ghostPruneFile, `---
type: Concept
title: Ghost Resource Concept
resource: file:///src/non_existent_code.js
generated:
  by: human:tester
  at: 2026-01-01T00:00:00Z
---
Concept pointing to deleted source file.
`);

  const orphanPruneFile = path.join(bundleRoot, 'concepts', 'orphan_prune.md');
  fs.writeFileSync(orphanPruneFile, `---
type: Concept
title: Orphaned Concept
generated:
  by: human:tester
  at: 2026-01-01T00:00:00Z
---
Unreferenced isolated concept.
`);

  // Link stale, deprecated, and ghost in index.md so they have inbound links, leaving orphan as the unlinked one
  const currentIdxContent = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  fs.writeFileSync(path.join(bundleRoot, 'index.md'), currentIdxContent + `
- [Stale Concept](/concepts/stale_prune.md)
- [Deprecated Feature](/concepts/deprecated_prune.md)
- [Ghost Resource Concept](/concepts/ghost_prune.md)
`);

  // 12b. Run okf-prune --check with filters and verify specific candidate detection
  function runPruneJson(extraArgs) {
    try {
      const out = execSync(`node "${scripts.prune}" ${extraArgs} --json`, { cwd: tempDir, stdio: ['pipe', 'pipe', 'pipe'] });
      return { code: 0, data: JSON.parse(out.toString()) };
    } catch (e) {
      if (e.stdout) {
        return { code: e.status || 1, data: JSON.parse(e.stdout.toString()) };
      }
      throw e;
    }
  }

  // Check --stale filter
  const staleCheck = runPruneJson('--check --stale');
  assert.equal(staleCheck.code, 1, 'Check with stale items should exit with code 1');
  assert.equal(staleCheck.data.totalPrunable, 1, 'Should detect exactly 1 stale concept');
  assert.equal(staleCheck.data.candidates[0].relPath, 'concepts/stale_prune.md');
  console.log('✓ okf-prune --check --stale correctly filtered expired concepts.');

  // Check --deprecated filter
  const depCheck = runPruneJson('--check --deprecated');
  assert.equal(depCheck.code, 1, 'Check with deprecated items should exit with code 1');
  assert.equal(depCheck.data.totalPrunable, 1, 'Should detect exactly 1 deprecated concept');
  assert.equal(depCheck.data.candidates[0].relPath, 'concepts/deprecated_prune.md');
  console.log('✓ okf-prune --check --deprecated correctly filtered deprecated concepts.');

  // Check --ghosts filter
  const ghostCheck = runPruneJson('--check --ghosts');
  assert.equal(ghostCheck.code, 1, 'Check with ghost items should exit with code 1');
  assert.ok(ghostCheck.data.candidates.some(c => c.relPath === 'concepts/ghost_prune.md'), 'Should detect ghost concept');
  console.log('✓ okf-prune --check --ghosts correctly filtered missing resource concepts.');

  // Check all candidates
  const allCheck = runPruneJson('--check');
  assert.equal(allCheck.code, 1, 'Check mode should exit with code 1 when candidates exist');
  assert.ok(allCheck.data.candidates.some(c => c.relPath === 'concepts/stale_prune.md'), 'Should include stale concept');
  assert.ok(allCheck.data.candidates.some(c => c.relPath === 'concepts/deprecated_prune.md'), 'Should include deprecated concept');
  assert.ok(allCheck.data.candidates.some(c => c.relPath === 'concepts/ghost_prune.md'), 'Should include ghost concept');
  assert.ok(allCheck.data.candidates.some(c => c.relPath === 'concepts/orphan_prune.md'), 'Should include orphan concept');
  console.log('✓ okf-prune --check correctly identified all prunable candidate categories.');

  // 12c. Run okf-prune in default archive mode
  const pruneOutput = runPruneJson('');
  assert.equal(pruneOutput.code, 0, 'Prune execution should succeed with exit code 0');
  assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'concepts', 'stale_prune.md')), 'Stale concept should be moved to archive/');
  assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'concepts', 'deprecated_prune.md')), 'Deprecated concept should be moved to archive/');
  assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'concepts', 'ghost_prune.md')), 'Ghost concept should be moved to archive/');
  assert.ok(fs.existsSync(path.join(bundleRoot, 'archive', 'concepts', 'orphan_prune.md')), 'Orphan concept should be moved to archive/');
  assert.ok(!fs.existsSync(stalePruneFile), 'Original stale file should be removed from active concepts');

  // Verify archived file frontmatter has status: deprecated and archived_at
  const archivedStaleContent = fs.readFileSync(path.join(bundleRoot, 'archive', 'concepts', 'stale_prune.md'), 'utf8');
  assert.ok(archivedStaleContent.includes('status: deprecated'), 'Archived concept should have status: deprecated');
  assert.ok(archivedStaleContent.includes('archived_at:'), 'Archived concept should have archived_at timestamp');

  // Verify index.md updated with ## Archived Concepts
  const updatedIndex = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  assert.ok(updatedIndex.includes('## Archived Concepts'), 'index.md should contain ## Archived Concepts section');
  assert.ok(updatedIndex.includes('/archive/concepts/stale_prune.md'), 'index.md should link to archived location');

  // Verify log.md updated with prune entry
  const updatedLog = fs.readFileSync(path.join(bundleRoot, 'log.md'), 'utf8');
  assert.ok(updatedLog.includes('Pruned (archived) concept'), 'log.md should record archived concepts');

  console.log('✓ okf-prune successfully archived concepts, updated index.md, and recorded changelog.');

  // 12d. Verify audit passes cleanly after pruning
  execSync(`node "${scripts.prune}" --check`, { cwd: tempDir });
  console.log('✓ okf-prune --check verified 0 prunable items remaining.');

  // 12e. Test --delete mode
  const deleteTestFile = path.join(bundleRoot, 'concepts', 'delete_target.md');
  fs.writeFileSync(deleteTestFile, `---
type: Concept
title: Delete Target
status: deprecated
---
Should be deleted.
`);
  const delOutput = runPruneJson('--delete --deprecated');
  assert.equal(delOutput.code, 0, 'Delete execution should succeed');
  assert.ok(!fs.existsSync(deleteTestFile), 'Target file should be deleted');
  console.log('✓ okf-prune --delete successfully removed target file.');

  // === STEP 13: TEST v1.7.0 PRE-COMPLETION DRIFT, SHORTHAND SOURCES & UNMAPPED DIRTY FILE GATE ===
  console.log('Step 13: Testing v1.7.0 working-tree drift, shorthand sources[], and unmapped dirty file gate...');

  // 13a. Create code file and concept using shorthand string array in sources:
  const shorthandCodeFile = path.join(tempDir, 'src', 'shorthand_sync.ts');
  fs.writeFileSync(shorthandCodeFile, 'export function syncCloud() { return true; }\n');

  // First run maintain so shorthand_sync.ts is in ## Not yet specified before concept binds it
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  assert.ok(
    fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8').includes('src/shorthand_sync.ts'),
    'shorthand_sync.ts should initially appear in ## Not yet specified'
  );

  const shorthandConceptFile = path.join(bundleRoot, 'concepts', 'shorthand_concept.md');
  const shorthandInitISO = new Date().toISOString();
  fs.writeFileSync(shorthandConceptFile, `---
type: Subsystem
title: Cloud Sync Service
description: Synchronizes local hub state with cloud storage.
generated:
  by: Antigravity/4.0
  at: ${shorthandInitISO}
sources:
  - src/shorthand_sync.ts
  - https://example.com/cloud-sync-spec
---

Handles cloud synchronization.
`);
  const idxBefore13 = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  fs.writeFileSync(
    path.join(bundleRoot, 'index.md'),
    idxBefore13.replace('## Concepts and Skills\n', '## Concepts and Skills\n- [Cloud Sync Service](/concepts/shorthand_concept.md)\n')
  );

  // Run maintain to graduate src/shorthand_sync.ts out of ## Not yet specified
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  const idxAfterGraduation = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  const notYetSection = idxAfterGraduation.split('## Not yet specified')[1] || '';
  assert.ok(!notYetSection.includes('src/shorthand_sync.ts'), 'Shorthand sources entry should graduate file out of ## Not yet specified');
  console.log('✓ Shorthand string entry in sources[] graduated file out of ## Not yet specified.');

  // Query by --file and --search should both match via shorthand sources[]
  const queryShorthandFile = execSync(`node "${scripts.query}" --file "src/shorthand_sync.ts"`, { cwd: tempDir }).toString();
  assert.ok(queryShorthandFile.includes('Cloud Sync Service'), 'okf-query --file should match shorthand string entry in sources[]');
  const queryShorthandSearch = execSync(`node "${scripts.query}" --search "shorthand_sync.ts"`, { cwd: tempDir }).toString();
  assert.ok(queryShorthandSearch.includes('Cloud Sync Service'), 'okf-query --search should index shorthand string entry in sources[]');
  console.log('✓ okf-query --file and --search matched shorthand string entry in sources[].');

  // Commit clean state
  execSync('git add . && git commit -m "feat: add shorthand sync concept"', { cwd: tempDir, stdio: 'ignore' });

  // 13b. Modify src/shorthand_sync.ts in working tree WITHOUT git commit
  execSync('node -e "setTimeout(() => {}, 1100)"');
  fs.writeFileSync(shorthandCodeFile, 'export function syncCloud() { return false; } // uncommitted edit\n');

  // lint --drift MUST detect uncommitted working-tree drift
  const uncommittedDriftLint = execSync(`node "${scripts.lint}" --drift`, { cwd: tempDir }).toString();
  assert.ok(uncommittedDriftLint.includes('Warning: Concept drift detected'), 'okf-lint --drift should detect uncommitted working-tree edits');
  console.log('✓ okf-lint --drift detected uncommitted working-tree edit before git commit.');

  // maintain --check MUST also detect uncommitted working-tree drift
  let maintainCheckFailed = false;
  try {
    execSync(`node "${scripts.maintain}" --check`, { cwd: tempDir, stdio: 'pipe' });
  } catch (e) {
    maintainCheckFailed = true;
  }
  assert.ok(maintainCheckFailed, 'okf-maintain --check should fail when uncommitted working-tree drift exists');

  // Update concept prose to reflect the uncommitted edit, then maintain should sync generated.at seamlessly without --ack-no-doc-change
  fs.appendFileSync(shorthandConceptFile, '\nUpdated syncCloud default return value.\n');
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  const postMaintainLint = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.equal(postMaintainLint.driftCount, 0, 'okf-lint --drift should report 0 concept drift after maintain syncs edited concept against working-tree mtime');
  console.log('✓ okf-maintain synced edited concept timestamp against uncommitted working-tree mtime.');

  // 13c. Create a new unmapped code file in a new subdirectory (and a non-code image asset)
  const unmappedCodeFile = path.join(tempDir, 'src', 'new_feature', 'unmapped_worker.ts');
  fs.mkdirSync(path.dirname(unmappedCodeFile), { recursive: true });
  fs.writeFileSync(unmappedCodeFile, 'export const worker = true;\n');
  const untrackedImageFile = path.join(tempDir, 'mobile_preview.jpeg');
  fs.writeFileSync(untrackedImageFile, 'fake-image-bytes');

  const unmappedLintJson = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.ok(
    unmappedLintJson.warnings.some(w => w.includes("Modified workspace file 'src/new_feature/unmapped_worker.ts' is not bound to any OKF concept")),
    'okf-lint --drift should warn when a modified/added code file is not bound to any concept'
  );
  assert.ok(
    !unmappedLintJson.warnings.some(w => w.includes('mobile_preview.jpeg')),
    'okf-lint --drift should not warn on non-code image assets'
  );
  console.log('✓ okf-lint --drift warned on unmapped dirty code file and ignored non-code image asset.');

  // Bind src/new_feature/unmapped_worker.ts to shorthand_concept.md and verify warning clears
  const updatedShorthandConcept = fs.readFileSync(shorthandConceptFile, 'utf8').replace(
    '  - src/shorthand_sync.ts',
    '  - src/shorthand_sync.ts\n  - src/new_feature/unmapped_worker.ts'
  );
  fs.writeFileSync(shorthandConceptFile, updatedShorthandConcept);
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });

  const finalLintJson = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.equal(finalLintJson.errors.length, 0, 'Final lint should have 0 errors');
  assert.equal(finalLintJson.driftCount, 0, 'Final lint should have 0 drift warnings once dirty code file is bound');
  assert.ok(!finalLintJson.warnings.some(w => w.includes('unmapped_worker.ts')), 'Warning for unmapped_worker.ts should be cleared');
  console.log('✓ Unmapped dirty code file warning cleared once bound to concept sources[].');

  // === STEP 14: TEST OKF WAYFINDER v0.2 TELEMETRY, ATTESTED RESOURCE EXCLUSION & CLUSTERING ===
  console.log('Step 14: Testing okf-wayfinder v0.2 resource tracking, frontier clustering, and --inspect telemetry...');

  // 14a. Add an active Attested Computation concept and a multi-file undocumented module
  const activeAttestedFile = path.join(bundleRoot, 'concepts', 'active_attested.md');
  fs.writeFileSync(activeAttestedFile, `---
type: Attested Computation
title: Active Revenue Calculation
runtime: bigquery
computation: file:///src/attested_comp.sql
executor:
  resource: file:///src/run-executor.js
  receipt: [job_id]
attester:
  resource: file:///src/run-attester.js
---
Active attested computation.
`);

  const paymentsDir = path.join(tempDir, 'payments');
  fs.mkdirSync(paymentsDir, { recursive: true });
  fs.writeFileSync(path.join(paymentsDir, 'index.js'), "const sync = require('../src/shorthand_sync.ts');\nfunction chargeCard() { return true; }\nmodule.exports = { chargeCard };\n");
  fs.writeFileSync(path.join(paymentsDir, 'helper.js'), 'export function formatCents(c) { return c / 100; }\n');

  const wfOut = JSON.parse(execSync(`node "${scripts.taxonomy}" --bundle "${bundleRoot}"`, { cwd: tempDir }).toString());
  assert.equal(wfOut.layoutMode, 'nested', 'wayfinder should detect nested layout mode');
  assert.ok(wfOut.subdirectories.includes('/concepts'), 'wayfinder should list /concepts subdirectory');
  assert.ok(Array.isArray(wfOut.concepts) && wfOut.concepts.some(c => c.title === 'Cloud Sync Service'), 'wayfinder should list active concepts');
  assert.ok(!wfOut.concepts.some(c => c.title === 'Stale Concept'), 'wayfinder should ignore archived concepts in archive/');
  assert.ok(!wfOut.frontier.some(f => f.path === 'src/attested_comp.sql'), 'wayfinder should exclude Attested Computation computation file from frontier');
  assert.ok(!wfOut.frontier.some(f => f.path === 'src/run-executor.js'), 'wayfinder should exclude Attested Computation executor.resource from frontier');
  assert.ok(!wfOut.frontier.some(f => f.path === 'src/run-attester.js'), 'wayfinder should exclude Attested Computation attester.resource from frontier');

  const paymentsGroup = wfOut.frontierGroups.find(g => g.directory === 'payments');
  assert.ok(paymentsGroup, 'wayfinder should cluster payments/ files into frontierGroups');
  assert.equal(paymentsGroup.primaryCandidate, 'payments/index.js', 'wayfinder should rank index.js as primaryCandidate');
  assert.ok(paymentsGroup.companionFiles.includes('payments/helper.js'), 'wayfinder should include helper.js in companionFiles');
  console.log('✓ wayfinder_taxonomy.js tracked Attested Computation resources, skipped archive/, and clustered frontierGroups.');

  // 14b. Test --inspect telemetry on payments/index.js
  const inspectOut = JSON.parse(execSync(`node "${scripts.taxonomy}" --bundle "${bundleRoot}" --inspect "payments/index.js"`, { cwd: tempDir }).toString());
  assert.equal(inspectOut.success, true, '--inspect should return success: true');
  assert.ok(inspectOut.exportedSymbols.includes('chargeCard'), '--inspect should extract exported symbol chargeCard');
  assert.ok(inspectOut.localImports.includes('src/shorthand_sync.ts'), '--inspect should resolve local relative import src/shorthand_sync.ts');
  assert.ok(inspectOut.relatedConcepts.some(c => c.markdownLink === '[Cloud Sync Service](/concepts/shorthand_concept.md)'), '--inspect should resolve imported file to existing OKF concept link');
  console.log('✓ wayfinder_taxonomy.js --inspect extracted exported symbols, local imports, and related OKF concept links.');

  // === STEP 15: TEST FULL-SUITE OKF v0.2 ALIGNMENT (QUERY, UPGRADE, PRUNE, LINT) ===
  console.log('Step 15: Testing full-suite OKF v0.2 alignment across okf-query, okf-upgrade, okf-prune, and okf-lint...');

  // 15a. okf-query --file on Attested Computation computation & attester.resource, and --search on runtime
  const queryCompOut = execSync(`node "${scripts.query}" --file src/attested_comp.sql`, { cwd: tempDir }).toString();
  assert.ok(queryCompOut.includes('Active Revenue Calculation'), 'okf-query --file should match Attested Computation computation URI');
  assert.ok(/Runtime:\s+bigquery/.test(queryCompOut), 'okf-query output should include Runtime metadata');
  const queryAttesterOut = execSync(`node "${scripts.query}" --file src/run-attester.js`, { cwd: tempDir }).toString();
  assert.ok(queryAttesterOut.includes('Active Revenue Calculation'), 'okf-query --file should match Attested Computation attester.resource URI');
  const queryRuntimeOut = execSync(`node "${scripts.query}" --search bigquery`, { cwd: tempDir }).toString();
  assert.ok(queryRuntimeOut.includes('Active Revenue Calculation'), 'okf-query --search should index runtime field');
  console.log('✓ okf-query matched Attested Computation computation, attester.resource, and runtime.');

  // 15b. okf-upgrade preserves shorthand string sources & id-less object sources and normalizes sources[].author
  const mixedSourcesFile = path.join(bundleRoot, 'concepts', 'mixed_sources.md');
  fs.writeFileSync(mixedSourcesFile, `---
type: Reference
title: Mixed Sources Reference
resource: bigquery://analytics-prod.core.events
timestamp: 2026-09-01T00:00:00Z
sources:
  - src/shorthand_sync.ts
  - id: doc-1
    resource: https://example.com/architecture
    title: Architecture Doc
    author: agent:Claude/3.5
    usage_count: 42
---
This reference cites the architecture doc[^doc-1] and links to [Cloud Sync Service](/concepts/shorthand_concept.md).
`);
  // Link mixed_sources.md from shorthand_concept.md so it is not an orphan
  fs.appendFileSync(shorthandConceptFile, '\nSee also [Mixed Sources Reference](/concepts/mixed_sources.md).\n');
  execSync(`node "${scripts.upgrade}"`, { cwd: tempDir, stdio: 'ignore' });
  const upgradedMixed = fs.readFileSync(mixedSourcesFile, 'utf8');
  assert.ok(upgradedMixed.includes('- src/shorthand_sync.ts'), 'okf-upgrade must preserve shorthand string sources');
  assert.ok(!upgradedMixed.includes('undefined'), 'okf-upgrade must never emit undefined in sources serialization');
  assert.ok(upgradedMixed.includes('author: Claude/3.5'), 'okf-upgrade must strip agent: prefix from sources[].author');
  assert.ok(upgradedMixed.includes('usage_count: 42'), 'okf-upgrade must preserve sources[].usage_count');
  console.log('✓ okf-upgrade preserved shorthand and structured sources and normalized sources[].author.');

  // 15c. okf-prune --check --ghosts ignores non-file:// URIs (e.g. bigquery://)
  const pruneGhostsJson = JSON.parse(execSync(`node "${scripts.prune}" --check --ghosts --json`, { cwd: tempDir }).toString());
  assert.ok(!pruneGhostsJson.candidates.some(c => c.relId.includes('mixed_sources')), 'okf-prune --ghosts must not flag bigquery:// URIs as missing local files');
  console.log('✓ okf-prune --ghosts ignored non-file:// URI schemes.');

  // 15d. okf-lint checks [^id] footnote attribution and lifecycle status
  const badFootnoteFile = path.join(bundleRoot, 'concepts', 'bad_footnote.md');
  fs.writeFileSync(badFootnoteFile, `---
type: Concept
title: Footnote Check Concept
status: stable
generated:
  by: human:tester
  at: 2026-09-01T00:00:00Z
sources:
  - id: unused-src
    resource: src/shorthand_sync.ts
---
Body cites an undefined footnote[^missing-src] and forgets unused-src.
`);
  const footnoteLintJson = JSON.parse(execSync(`node "${scripts.lint}" --json`, { cwd: tempDir }).toString());
  assert.ok(footnoteLintJson.warnings.some(w => w.includes("Body references footnote '[^missing-src]' which is not defined")), 'okf-lint should warn on undefined [^id] footnote in body');
  fs.unlinkSync(badFootnoteFile);
  console.log('✓ okf-lint verified [^id] footnote attribution against sources[].id.');

  // 15e. Transitive concept drift & CRLF preservation in a single okf-maintain pass
  const crlfDependentFile = path.join(bundleRoot, 'concepts', 'dependent_concept.md');
  const oldTransIso = new Date(Date.now() - 120000).toISOString();
  const crlfContent = [
    '---',
    'type: Specification',
    'title: Dependent Specification',
    'description: Depends on Cloud Sync Service concept.',
    'resource: docs/okf/concepts/shorthand_concept.md',
    'generated:',
    '  by: Antigravity/4.0',
    `  at: ${oldTransIso}`,
    '---',
    '',
    '# Dependent Specification',
    'References [Cloud Sync Service](/concepts/shorthand_concept.md).'
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(crlfDependentFile, crlfContent, 'utf8');

  // Modify src/shorthand_sync.ts so shorthand_concept.md drifts, which transitively drifts dependent_concept.md
  fs.writeFileSync(shorthandCodeFile, 'export function syncCloud() { return "transitive-test"; }\n');
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });

  // Verify a SINGLE maintain pass cleared drift for BOTH shorthand_concept.md and dependent_concept.md
  const transLintJson = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  const conceptDriftWarnings = transLintJson.warnings.filter(w => w.includes('Concept drift detected'));
  assert.equal(conceptDriftWarnings.length, 0, 'Single okf-maintain pass must clear transitive concept-to-concept drift');
  const updatedCrlfContent = fs.readFileSync(crlfDependentFile, 'utf8');
  assert.ok(!updatedCrlfContent.includes(`at: ${oldTransIso}`), 'dependent_concept.md timestamp must be updated transitively');
  assert.ok(updatedCrlfContent.startsWith('---\r\n'), 'updateConceptTimestamp must preserve CRLF line endings in frontmatter');
  console.log('✓ okf-maintain resolved transitive concept-to-concept drift and preserved CRLF in a single pass.');

  // 15f. okf-query smart section excerpting on large concepts (> 12 KB) and --full override
  const largeBody = '# Section One\n' + 'A'.repeat(13000) + '\n\n# Section Two SpecialToken\nMatched paragraph with SpecialToken.\n';
  const largeConceptFile = path.join(bundleRoot, 'concepts', 'large_concept.md');
  fs.writeFileSync(largeConceptFile, `---
type: Reference
title: Large Reference Doc
resource: src/shorthand_sync.ts
generated:
  by: Antigravity/4.0
  at: ${new Date().toISOString()}
---
${largeBody}`);
  const excerptOut = execSync(`node "${scripts.query}" --search SpecialToken`, { cwd: tempDir }).toString();
  assert.ok(excerptOut.includes('[Matching Sections for "SpecialToken"]'), 'okf-query --search should excerpt matching sections on >12KB concepts');
  assert.ok(excerptOut.length < 4000, 'Excerpted output should be compact');
  const fullOut = execSync(`node "${scripts.query}" --search SpecialToken --full`, { cwd: tempDir }).toString();
  assert.ok(fullOut.length > 13000, 'okf-query --search --full should print full concept body');
  fs.unlinkSync(largeConceptFile);
  console.log('✓ okf-query excerpted matching sections on >12KB concepts and supported --full.');

  // 15g. Frontier section surgery, prose/Provenance preservation, directory binding & nested bundle exclusion
  const sqlFixesDir = path.join(tempDir, 'sql-fixes');
  fs.mkdirSync(sqlFixesDir, { recursive: true });
  fs.writeFileSync(path.join(sqlFixesDir, 'patch01.sql'), 'UPDATE accounts SET active = 1;\n');
  fs.writeFileSync(path.join(tempDir, 'src', 'explained_in_prose.js'), 'module.exports = {};\n');

  // Create a nested OKF bundle inside subpkg/okf with okf_version in index.md
  const nestedBundleDir = path.join(tempDir, 'subpkg', 'okf');
  fs.mkdirSync(nestedBundleDir, { recursive: true });
  fs.writeFileSync(path.join(nestedBundleDir, 'index.md'), '---\nokf_version: 0.2\n---\n# Nested Bundle\n');
  fs.writeFileSync(path.join(nestedBundleDir, 'nested-concept.md'), '---\ntype: Concept\ntitle: Nested\n---\nBody\n');

  // Bind sql-fixes/ directory on shorthand_concept.md
  fs.writeFileSync(
    shorthandConceptFile,
    fs.readFileSync(shorthandConceptFile, 'utf8').replace(
      '  - src/shorthand_sync.ts',
      '  - src/shorthand_sync.ts\n  - sql-fixes/'
    )
  );

  // Craft index.md with prose in ## Not yet specified, a stale self-bundle bullet, and a trailing ## Provenance section
  const indexWithProseAndProvenance = [
    '---',
    'okf_version: 0.2',
    '---',
    '',
    '# Index',
    '',
    '## Concepts and Skills',
    '- [Cloud Sync Service](/concepts/shorthand_concept.md)',
    '',
    '## Not yet specified',
    'The helper `src/explained_in_prose.js` is intentionally lightweight and documented inline.',
    '- `docs/okf/index.md` — Undocumented codebase file.',
    '- `sql-fixes/patch01.sql` — Undocumented codebase file.',
    '',
    '## Provenance',
    'Hand-written provenance notes that must remain byte-for-byte intact.'
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(path.join(bundleRoot, 'index.md'), indexWithProseAndProvenance, 'utf8');

  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  const afterSurgeryIndex = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  assert.ok(afterSurgeryIndex.includes('\r\n'), 'updateIndexFrontier must preserve CRLF line endings');
  assert.ok(afterSurgeryIndex.includes('The helper `src/explained_in_prose.js` is intentionally lightweight'), 'Hand-written prose in ## Not yet specified must be preserved');
  assert.ok(!afterSurgeryIndex.includes('- `src/explained_in_prose.js`'), 'File already mentioned in index prose must not be added again as a bullet');
  assert.ok(!afterSurgeryIndex.includes('docs/okf/index.md'), 'Stale bundle-internal bullets must be self-healed and removed');
  assert.ok(!afterSurgeryIndex.includes('sql-fixes/patch01.sql'), 'File inside bound sql-fixes/ directory must be graduated from frontier');
  assert.ok(!afterSurgeryIndex.includes('subpkg/okf'), 'Nested OKF bundle files must not be listed as undocumented');
  assert.ok(afterSurgeryIndex.includes('## Provenance\r\nHand-written provenance notes that must remain byte-for-byte intact.'), 'Trailing ## Provenance section must be preserved byte-for-byte');

  // Second run must be a strict no-op on index.md
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  const secondSurgeryIndex = fs.readFileSync(path.join(bundleRoot, 'index.md'), 'utf8');
  assert.strictEqual(secondSurgeryIndex, afterSurgeryIndex, 'Second maintain run must leave index.md untouched');

  // Wayfinder must also skip sql-fixes/ and subpkg/okf
  const wfAfterDirBind = JSON.parse(execSync(`node "${scripts.taxonomy}" --bundle "${bundleRoot}"`, { cwd: tempDir }).toString());
  assert.ok(!wfAfterDirBind.frontier.some(f => f.path.startsWith('sql-fixes/')), 'wayfinder must exclude files covered by directory binding');
  assert.ok(!wfAfterDirBind.frontier.some(f => f.path.startsWith('subpkg/okf/')), 'wayfinder must exclude nested OKF bundles');
  console.log('✓ Frontier section surgery preserved prose & Provenance, respected directory bindings, and skipped nested bundles.');

  // === STEP 16: TEST SAME-COMMIT DRIFT TOLERANCE, MISSING RESOURCE LINT, MULTI-WORD QUERY, STEERING CRLF & EXTERNAL --bundle ===
  console.log('Step 16: Testing same-commit drift tolerance, missing-resource lint warning, tokenized search, CRLF steering, and external --bundle...');

  // 16a. Same-commit timestamp drift tolerance: maintain runs before git commit, then commit happens 1s later
  fs.writeFileSync(shorthandCodeFile, 'export function syncCloud() { return "same-commit-test"; }\n');
  execSync(`node "${scripts.maintain}"`, { cwd: tempDir, stdio: 'ignore' });
  execSync('node -e "setTimeout(() => {}, 1100)"');
  execSync('git add . && git commit -m "feat: commit code and maintained concepts together"', { cwd: tempDir, stdio: 'ignore' });

  const postCommitLintJson = JSON.parse(execSync(`node "${scripts.lint}" --drift --json`, { cwd: tempDir }).toString());
  assert.equal(postCommitLintJson.driftCount, 0, 'Concepts committed in the same commit as their bound resource must not trigger post-commit drift');
  execSync(`node "${scripts.maintain}" --check`, { cwd: tempDir, stdio: 'ignore' });
  console.log('✓ Same-commit timestamp drift tolerance verified across okf-lint and okf-maintain.');

  // 16b. Missing local resource/sources warning in okf-lint
  const missingResConcept = path.join(bundleRoot, 'concepts', 'missing_res_test.md');
  fs.writeFileSync(missingResConcept, `---
type: Subsystem
title: Missing Resource Test
resource: src/deleted_on_branch.ts
generated:
  by: Antigravity/4.0
  at: ${new Date().toISOString()}
---
Body.
`);
  const missingResLint = JSON.parse(execSync(`node "${scripts.lint}" --json`, { cwd: tempDir }).toString());
  assert.ok(
    missingResLint.warnings.some(w => w.includes('Warning: Missing local resource') && w.includes('src/deleted_on_branch.ts')),
    'okf-lint should warn when an active concept binds a non-existent local resource/sources path'
  );
  fs.unlinkSync(missingResConcept);
  console.log('✓ okf-lint warned on missing local resource/sources path.');

  // 16c. Multi-word tokenized --search in okf-query
  const multiWordOut = execSync(`node "${scripts.query}" --search "cloud storage sync hub"`, { cwd: tempDir }).toString();
  assert.ok(multiWordOut.includes('Cloud Sync Service'), 'okf-query --search should match multi-word non-contiguous token queries');
  console.log('✓ okf-query --search matched multi-word tokenized query.');

  // 16c-2. Comma-separated keyword lists (mirroring --file syntax) must tokenize, not collapse into one token
  const commaSearchOut = execSync(`node "${scripts.query}" --search "cloud,storage,sync,hub"`, { cwd: tempDir }).toString();
  assert.ok(commaSearchOut.includes('Cloud Sync Service'), 'okf-query --search should split comma-separated keyword lists into tokens');
  console.log('✓ okf-query --search tokenized comma-separated keyword list.');

  // 16d. CRLF preservation in inspectAndSyncSteeringFile and other-branch bundle hint
  const crlfClaude = path.join(tempDir, 'CLAUDE.md');
  fs.writeFileSync(crlfClaude, '# Project\r\n\r\n## Knowledge Bundle / OKF\r\nOld notice.\r\n\r\n<!-- okf-steering-version: 1.7.0 -->\r\n', 'utf8');
  execSync(`node "${scripts.maintain}" --sync-steering`, { cwd: tempDir, stdio: 'ignore' });
  const healedCrlfClaude = fs.readFileSync(crlfClaude, 'utf8');
  assert.ok(healedCrlfClaude.includes('\r\n'), 'inspectAndSyncSteeringFile must preserve CRLF line endings');
  assert.ok(!healedCrlfClaude.replace(/\r\n/g, '').includes('\n'), 'inspectAndSyncSteeringFile must not introduce bare LF into a CRLF file');
  fs.unlinkSync(crlfClaude);

  let branchHintCaught = false;
  try {
    execSync(`node "${scripts.maintain}" --bundle "${path.join(tempDir, 'nonexistent_okf')}" --json`, { cwd: tempDir, stdio: 'pipe' });
  } catch (e) {
    const errJson = JSON.parse(e.stdout.toString());
    assert.ok(Array.isArray(errJson.otherBranches) && errJson.otherBranches.length > 0, 'maintain should report otherBranches when bundle is missing at target path');
    assert.ok(errJson.error.includes('Hint: An OKF bundle exists on branch'), 'maintain error message should include branch checkout hint');
    branchHintCaught = true;
  }
  assert.ok(branchHintCaught, 'maintain should exit 1 with branch hint when bundle is missing');
  console.log('✓ CRLF steering sync and missing-bundle branch hint verified.');

  // 16e. External --bundle workspaceRoot resolution when invoked from outside the repo
  const externalCwd = os.tmpdir();
  const extPruneJson = JSON.parse(execSync(`node "${scripts.prune}" --check --ghosts --json --bundle "${bundleRoot}"`, { cwd: externalCwd }).toString());
  assert.equal(extPruneJson.totalPrunable, 0, 'okf-prune with external --bundle must resolve workspaceRoot to target repo root');
  const extQueryOut = execSync(`node "${scripts.query}" --file "src/shorthand_sync.ts" --bundle "${bundleRoot}"`, { cwd: externalCwd }).toString();
  assert.ok(extQueryOut.includes('Cloud Sync Service'), 'okf-query --file with external --bundle must resolve against target repo root');
  console.log('✓ External --bundle workspaceRoot resolution verified across tools.');

  console.log('\n======================================');
  console.log('🎉 ALL LIFE CYCLE TEST CASES PASSED SUCCESSFULLY!');
  console.log('======================================');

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

  const repoRootDir = path.resolve(__dirname, '..');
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

  // === STEP 21: QUERY PRECISION, BASENAME FALLBACK, OUTPUT BUDGETING & BATCHED GIT LOG ===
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
  assert.ok(fs.existsSync(path.resolve(__dirname, '../okf-learn/SKILL.md')), 'okf-learn/SKILL.md must exist');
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
    const repoRoot = path.resolve(__dirname, '..');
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
  const { createGitDrift } = require(path.resolve(__dirname, '../okf-maintain/scripts/lib/git-drift.js'));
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
  const okfCore = require(path.resolve(__dirname, '../scripts/lib/okf-core.js'));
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

  const maintainConceptBody = fs.readFileSync(path.resolve(__dirname, '../docs/okf/concepts/okf-maintain-skill.md'), 'utf8')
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
  const { auditSteeringNotices } = require('../okf-lint/scripts/lib/steering-audit.js');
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
  // Cleanup temp files
  fs.rmSync(tempDir, { recursive: true, force: true });
}
