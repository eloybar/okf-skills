'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');
const {
  SCRIPTS,
  createTempDir,
  initGitRepo,
  cleanupDir
} = require('./helpers.js');

/**
 * Create an isolated temporary Git workspace containing the query-perf fixture bundle.
 */
function createQueryPerfFixture(prefix = 'okf-query-test-') {
  const tempDir = createTempDir(prefix);
  initGitRepo(tempDir);
  fs.writeFileSync(path.join(tempDir, 'README.md'), '# Sandbox\n', 'utf8');
  execSync('git add . && git commit -m "chore: init"', { cwd: tempDir, stdio: 'ignore' });

  const workspace = path.join(tempDir, 'query-perf-project');
  const bundle = path.join(workspace, 'okf');
  fs.mkdirSync(path.join(bundle, 'z_frontend'), { recursive: true });
  fs.mkdirSync(path.join(bundle, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'src', 'routes'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'admin_panel.js'), 'console.log("admin panel");\n', 'utf8');
  fs.writeFileSync(path.join(workspace, 'src', 'routes', 'settings_route.js'), 'console.log("settings route");\n', 'utf8');
  fs.writeFileSync(path.join(bundle, 'index.md'), '---\nokf_version: 0.2\n---\n# Query Perf OKF\n\n## Concepts\n\n## Not yet specified\n', 'utf8');
  fs.writeFileSync(path.join(bundle, 'log.md'), '# Log\n', 'utf8');

  for (let i = 1; i <= 5; i++) {
    fs.writeFileSync(
      path.join(bundle, 'specs', `a_spec_${i}.md`),
      `---\ntype: Specification\ntitle: Secondary Spec ${i}\ndescription: Cross-cutting specification ${i} referencing admin_panel.\nresource: src/routes/settings_route.js\nsources:\n  - admin_panel.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec ${i}\n\nSECONDARY_BODY_MARKER_${i} mentions global config store admin settings in body text.\n`,
      'utf8'
    );
  }

  fs.writeFileSync(
    path.join(bundle, 'z_frontend', 'z_admin_panel.md'),
    `---\ntype: Module\ntitle: Primary Admin Panel Module\ndescription: Global config store admin panel primary module.\nresource: admin_panel.js\ntags: [global, config, store, admin]\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Primary Admin Panel Module\n\nPRIMARY_ADMIN_PANEL_BODY_MARKER with full architectural details.\n`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(bundle, 'specs', 'a_spec_6.md'),
    `---\ntype: Specification\ntitle: Secondary Spec 6\ndescription: Another spec.\nresource: src/routes/settings_route.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec 6\n\nSECONDARY_BODY_MARKER_6 also mentions global config store admin in body.\n`,
    'utf8'
  );

  return { tempDir, workspace, bundle };
}

test('okf-query primary vs secondary ranking, basename/suffix fallback, search budgeting, and batched git log', () => {
  const { tempDir, workspace, bundle } = createQueryPerfFixture('okf-query-rank-');
  const maintainMod = require(SCRIPTS.maintain);
  const lintMod = require(SCRIPTS.lint);
  const noTelEnv = { ...process.env, OKF_DISABLE_TELEMETRY: '1' };

  try {
    // 21a. Primary resource concept must rank FIRST on --file admin_panel.js, and secondary sources: beyond top 3 must be compact unless --full is passed
    const fileQueryOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'admin_panel.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    const primaryPos = fileQueryOut.indexOf('[Concept: Primary Admin Panel Module]');
    const firstSecondaryPos = fileQueryOut.indexOf('[Concept: Secondary Spec 1]');
    assert.ok(primaryPos !== -1 && firstSecondaryPos !== -1 && primaryPos < firstSecondaryPos, 'Primary resource: concept must appear before secondary sources: concepts');
    assert.ok(fileQueryOut.includes('PRIMARY_ADMIN_PANEL_BODY_MARKER'), 'Primary resource concept body must be included in full');
    assert.ok(!fileQueryOut.includes('SECONDARY_BODY_MARKER_5'), 'Secondary sources: concepts beyond top 3 budget must omit full body by default');
    assert.ok(fileQueryOut.includes('Matched via secondary sources: binding'), 'Compacted secondary concepts must include explanatory summary note');

    const fileQueryFullOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'admin_panel.js', '--full'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(fileQueryFullOut.includes('SECONDARY_BODY_MARKER_5'), '--full must print full bodies for all secondary sources: concepts');

    // 21b. Suffix / Basename fallback when agent guesses wrong directory prefix (e.g. js/admin_panel.js or routes/settings_route.js)
    const basenameQueryOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'js/admin_panel.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(basenameQueryOut.includes('[Concept: Primary Admin Panel Module]'), 'okf-query --file js/admin_panel.js must resolve admin_panel.js via basename fallback');
    assert.ok(
      basenameQueryOut.includes('Note: Queried path(s) not found on disk: js/admin_panel.js'),
      'okf-query must emit a missing-file note when a queried --file path does not exist on disk and resolves via fallback'
    );
    assert.ok(
      basenameQueryOut.includes('Sources:     admin_panel.js'),
      'okf-query must print Sources: header line for concepts with secondary sources'
    );

    const suffixQueryOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'routes/settings_route.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(suffixQueryOut.includes('[Concept: Secondary Spec 1]'), 'okf-query --file routes/settings_route.js must resolve src/routes/settings_route.js via suffix/basename fallback');

    const mdBasenameOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'z_admin_panel.md'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      mdBasenameOut.includes('[Concept: Primary Admin Panel Module]'),
      'okf-query --file on a bare concept .md filename must resolve the concept via Tier 1C basename fallback'
    );

    // Direct concept file querying and space-separated multi-arg --file / --search
    const directConceptQueryOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'docs/okf/z_frontend/z_admin_panel.md'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      directConceptQueryOut.includes('[Concept: Primary Admin Panel Module]'),
      'okf-query --file on a concept markdown path must return the concept itself at Tier 1A primary'
    );

    const unquotedSearchOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'Primary', 'Admin', 'Panel'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      unquotedSearchOut.includes('[Concept: Primary Admin Panel Module]'),
      'okf-query --search must accept unquoted multi-word search queries'
    );

    // 21c. Search header-weighted ranking, top-5 full-body budget, and search miss message
    const searchOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'global config store admin'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    const searchPrimaryPos = searchOut.indexOf('[Concept: Primary Admin Panel Module]');
    const searchSpec1Pos = searchOut.indexOf('[Concept: Secondary Spec 1]');
    assert.ok(searchPrimaryPos !== -1 && searchPrimaryPos < searchSpec1Pos, 'Concept matching search tokens in title/tags/description must rank above body-only matches');
    assert.ok(searchOut.includes('[Concept: Secondary Spec 6]'), 'All matching concepts must still have their header block listed in search output');
    assert.ok(!searchOut.includes('SECONDARY_BODY_MARKER_6'), 'Search matches ranked #6+ must omit full body by default');
    assert.ok(searchOut.includes('Additional search match ['), 'Compacted search matches #6+ must include explanatory summary note');

    const searchFullOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'global config store admin', '--full'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(searchFullOut.includes('SECONDARY_BODY_MARKER_6'), '--search with --full must include all matched bodies');

    const searchMissOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'non_existent_xyz_topic_999'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      searchMissOut.includes('No matching OKF concepts found for search: non_existent_xyz_topic_999'),
      'okf-query --search miss must include the searched query string'
    );

    // Space-separated multiple file paths with oversized_spec.md present
    fs.writeFileSync(
      path.join(bundle, 'specs', 'oversized_spec.md'),
      '---\ntype: Specification\ntitle: Oversized Spec\ndescription: Spec over 12KB.\nresource: src/routes/settings_route.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Oversized Spec\n\n' + 'Z'.repeat(13500) + '\n',
      'utf8'
    );
    const multiSpaceFileQueryOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'admin_panel.js', 'src/routes/settings_route.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      multiSpaceFileQueryOut.includes('[Concept: Primary Admin Panel Module]') &&
        multiSpaceFileQueryOut.includes('[Concept: Oversized Spec]'),
      'okf-query --file must accept space-separated multiple file paths'
    );

    // 21d. Batched git log commit timestamp map in maintain.js and lint.js
    assert.strictEqual(typeof maintainMod.getRepoCommitTimeMap, 'function', 'maintain.js must export getRepoCommitTimeMap');
    assert.strictEqual(typeof lintMod.getRepoCommitTimeMap, 'function', 'lint.js must export getRepoCommitTimeMap');
    const repoCommitMap = maintainMod.getRepoCommitTimeMap(tempDir);
    assert.ok(repoCommitMap instanceof Map && repoCommitMap.size > 0, 'getRepoCommitTimeMap must populate commit timestamps in batch');
  } finally {
    cleanupDir(tempDir);
  }
});

test('okf-query multi-file deduplication, cumulative output budget, --budget override, and matching-section retention', () => {
  const { tempDir, workspace, bundle } = createQueryPerfFixture('okf-query-budget-');
  const noTelEnv = { ...process.env, OKF_DISABLE_TELEMETRY: '1' };

  try {
    // 22e. Multi-file --file deduplication
    const multiFileOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'admin_panel.js,src/routes/settings_route.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(multiFileOut.includes('[Concept: Primary Admin Panel Module]'), 'Multi-file query must include Primary Admin Panel Module');
    assert.ok(multiFileOut.includes('[Concept: Secondary Spec 1]'), 'Multi-file query must include Secondary Spec 1');
    const spec1Occurrences = multiFileOut.split('[Concept: Secondary Spec 1]').length - 1;
    assert.strictEqual(spec1Occurrences, 1, 'Multi-file query must deduplicate concepts matching multiple queried files');

    // Heavy specs to exercise cumulative total output budget (<32KB & <=9.5KB default, --budget override, >40KB --full)
    for (let i = 1; i <= 4; i++) {
      fs.writeFileSync(
        path.join(bundle, 'specs', `a_spec_${i}.md`),
        `---\ntype: Specification\ntitle: Secondary Spec ${i}\ndescription: Heavy spec ${i}.\nresource: src/routes/settings_route.js\nsources:\n  - admin_panel.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Secondary Spec ${i}\n\n` + `HEAVY_SECTION_${i}_`.repeat(600) + '\n',
        'utf8'
      );
    }

    const budgetedHeavyOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'src/routes/settings_route.js'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(Buffer.byteLength(budgetedHeavyOut, 'utf8') < 32000, 'Default cumulative query budget must keep multi-concept output well under the 40KB bloat threshold');
    assert.ok(
      Buffer.byteLength(budgetedHeavyOut, 'utf8') <= 9500,
      `Default multi-concept okf-query output must stay <= 9500B to avoid CLI middle-truncation, got ${Buffer.byteLength(budgetedHeavyOut, 'utf8')}B`
    );

    const customBudgetOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'src/routes/settings_route.js', '--budget', '16000'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      Buffer.byteLength(customBudgetOut, 'utf8') > 9500 && Buffer.byteLength(customBudgetOut, 'utf8') <= 16500,
      `--budget 16000 must allow larger output up to ~16KB, got ${Buffer.byteLength(customBudgetOut, 'utf8')}B`
    );

    const fullHeavyOut = execFileSync(process.execPath, [SCRIPTS.query, '--file', 'src/routes/settings_route.js', '--full'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(Buffer.byteLength(fullHeavyOut, 'utf8') > 40000, '--full must bypass cumulative output budget and print all concept bodies');

    // Add oversized_spec.md (>12KB) so multiple "Spec" concepts exceed the 32KB cumulative search --full cap
    fs.writeFileSync(
      path.join(bundle, 'specs', 'oversized_spec.md'),
      '---\ntype: Specification\ntitle: Oversized Spec\ndescription: Spec over 12KB.\nresource: src/routes/settings_route.js\ngenerated:\n  by: Antigravity/4.0\n  at: 2026-11-04T00:00:00Z\n---\n# Oversized Spec\n\n' + 'Z'.repeat(13500) + '\n',
      'utf8'
    );

    // okf-query --search with --full across multiple matching concepts caps cumulative output below 40KB
    const fullSearchHeavyOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'Spec', '--full'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      Buffer.byteLength(fullSearchHeavyOut, 'utf8') < 40000,
      'okf-query --search with --full across multiple matching concepts must cap cumulative output below 40KB to prevent context bloat'
    );
    assert.ok(
      fullSearchHeavyOut.includes('Omitted full body to stay within cumulative context budget'),
      'okf-query --search --full must omit trailing concept bodies once the 32KB cumulative budget is reached'
    );

    // Matching-section retention when combined matching sections exceed budget
    const deepMatchConceptPath = path.join(bundle, 'specs', 'deep_match_spec.md');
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
    const deepSearchOut = execFileSync(process.execPath, [SCRIPTS.query, '--search', 'BUCKET_ISOLATION_NEEDLE TELEMETRY_NEEDLE'], {
      cwd: workspace,
      env: noTelEnv,
      encoding: 'utf8'
    });
    assert.ok(
      Buffer.byteLength(deepSearchOut, 'utf8') <= 9500,
      `Default --search output with oversized matching sections must stay <= 9500B, got ${Buffer.byteLength(deepSearchOut, 'utf8')}B`
    );
    assert.ok(
      deepSearchOut.includes('[Matching Sections for "BUCKET_ISOLATION_NEEDLE TELEMETRY_NEEDLE"]') &&
        deepSearchOut.includes('BUCKET_ISOLATION_NEEDLE'),
      'okf-query --search must retain ranked matching sections instead of falling back to the top of the file when combined sections exceed budget'
    );
  } finally {
    cleanupDir(tempDir);
  }
});

test('okf-query telemetry emission records query_miss and fallback_used to OKF_TELEMETRY_PATH', () => {
  const { tempDir, workspace } = createQueryPerfFixture('okf-query-tel-');
  try {
    const customTelemetryPath = path.join(tempDir, 'custom-telemetry', 'telemetry.jsonl');
    const telEnv = { ...process.env, OKF_TELEMETRY_PATH: customTelemetryPath, OKF_DISABLE_TELEMETRY: '0' };

    execFileSync(process.execPath, [SCRIPTS.query, '--file', 'unknown_folder/totally_missing_file.js'], {
      cwd: workspace,
      env: telEnv
    });
    execFileSync(process.execPath, [SCRIPTS.query, '--file', 'js/admin_panel.js'], {
      cwd: workspace,
      env: telEnv
    });

    assert.ok(fs.existsSync(customTelemetryPath), 'OKF scripts must create and append to telemetry.jsonl');
    const telLines = fs.readFileSync(customTelemetryPath, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
    assert.strictEqual(telLines.length, 2, 'Two query invocations must produce 2 telemetry records');
    assert.ok(telLines[0].anomalies.includes('query_miss'), 'First query must record query_miss anomaly');
    assert.ok(telLines[1].anomalies.includes('fallback_used'), 'Second query must record fallback_used anomaly');
  } finally {
    cleanupDir(tempDir);
  }
});
