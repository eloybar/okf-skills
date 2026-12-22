#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const queryMod = require('../okf-query/scripts/query.js');
const learnMod = require('../okf-learn/scripts/learn.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS = ['okf', 'okf-wayfinder', 'okf-query', 'okf-lint', 'okf-maintain', 'okf-visualize', 'okf-learn'];

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function countLines(filePath) {
  if (!fs.existsSync(filePath)) return 0;
  return fs.readFileSync(filePath, 'utf8').split(/\r?\n/).length;
}

function measureSuiteComplexity(repoRoot = REPO_ROOT) {
  let skillPromptBytes = 0;
  for (const s of SKILLS) {
    const mdPath = path.join(repoRoot, s, 'SKILL.md');
    if (fs.existsSync(mdPath)) {
      skillPromptBytes += fs.statSync(mdPath).size;
    }
  }
  const classifierLines =
    countLines(path.join(repoRoot, 'okf-learn', 'scripts', 'lib', 'transcript-helpers.js')) +
    countLines(path.join(repoRoot, 'okf-learn', 'scripts', 'lib', 'shell-classifier.js'));
  const normalizedComplexity = round3((skillPromptBytes / 50000) + (classifierLines / 1000));
  return { skillPromptBytes, classifierLines, normalizedComplexity };
}

function computeF1(tp, fp, fn) {
  const denom = 2 * tp + fp + fn;
  return denom === 0 ? 1 : round3((2 * tp) / denom);
}

function extractConceptsFromCliOutput(stdout) {
  const files = [];
  const re = /^File:\s*([^\r\n]+)$/gm;
  let m;
  while ((m = re.exec(stdout)) !== null) {
    const f = m[1].trim().replace(/\\/g, '/');
    if (f && !files.includes(f)) files.push(f);
  }
  return files;
}

function runRetrievalCase(caseDef, bundleRoot, workspaceRoot, concepts) {
  if (caseDef.mode === 'search') {
    const ranked = queryMod.rankSearchMatches(concepts, caseDef.query, queryMod.collectConceptResourceUris);
    const topFiles = ranked.slice(0, 5).map(item => item.concept.relativePath.replace(/\\/g, '/'));
    const maxBytes = caseDef.maxBytes || 9500;
    const cli = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'okf-query', 'scripts', 'query.js'), '--bundle', bundleRoot, '--search', caseDef.query],
      {
        cwd: workspaceRoot,
        encoding: 'utf8',
        env: { ...process.env, OKF_DISABLE_TELEMETRY: '1' }
      }
    );
    const out = cli.stdout || '';
    const outBytes = Buffer.byteLength(out, 'utf8');
    const cliConcepts = extractConceptsFromCliOutput(out);
    const matchedList = cliConcepts.length > 0 ? cliConcepts : topFiles;
    const expected = caseDef.expectedConcepts || [];
    const hitIdx = expected.length ? matchedList.findIndex(f => expected.includes(f)) : -1;
    const recallAt3 = caseDef.expectedEmpty
      ? (matchedList.length === 0 ? 1 : 0)
      : (hitIdx !== -1 && hitIdx < 3 ? 1 : 0);
    const rr = caseDef.expectedEmpty
      ? (matchedList.length === 0 ? 1 : 0)
      : (hitIdx !== -1 ? 1 / (hitIdx + 1) : 0);
    const ceilingFit = outBytes <= maxBytes ? 1 : 0;
    const isMiss = !caseDef.expectedEmpty && matchedList.length === 0;
    return {
      id: caseDef.id,
      split: caseDef.split,
      mode: caseDef.mode,
      query: caseDef.query,
      recallAt3,
      rr,
      isMiss,
      ceilingFit,
      outBytes,
      matched: matchedList,
      expected
    };
  }

  // File mode
  if (caseDef.isHygiene && queryMod.isRootHygieneFile(caseDef.query)) {
    return {
      id: caseDef.id,
      split: caseDef.split,
      mode: caseDef.mode,
      query: caseDef.query,
      recallAt3: 1,
      rr: 1,
      isMiss: false,
      ceilingFit: 1,
      outBytes: 0,
      matched: [],
      expected: caseDef.expectedConcepts || [],
      hygieneExcluded: true
    };
  }
  const cli = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'okf-query', 'scripts', 'query.js'), '--bundle', bundleRoot, '--file', caseDef.query],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: { ...process.env, OKF_DISABLE_TELEMETRY: '1' }
    }
  );
  const out = cli.stdout || '';
  const outBytes = Buffer.byteLength(out, 'utf8');
  const maxBytes = caseDef.maxBytes || 9500;
  const matched = extractConceptsFromCliOutput(out);
  const expected = caseDef.expectedConcepts || [];
  const hitIdx = expected.length ? matched.findIndex(f => expected.includes(f)) : -1;
  const recallAt3 = caseDef.expectedEmpty
    ? (matched.length === 0 ? 1 : 0)
    : (hitIdx !== -1 && hitIdx < 3 ? 1 : 0);
  const rr = caseDef.expectedEmpty
    ? (matched.length === 0 ? 1 : 0)
    : (hitIdx !== -1 ? 1 / (hitIdx + 1) : 0);
  const ceilingFit = outBytes <= maxBytes ? 1 : 0;
  const isMiss = !caseDef.expectedEmpty && matched.length === 0;
  return {
    id: caseDef.id,
    split: caseDef.split,
    mode: caseDef.mode,
    query: caseDef.query,
    recallAt3,
    rr,
    isMiss,
    ceilingFit,
    outBytes,
    matched,
    expected
  };
}

function evaluateSplit({ retrievalResults, classifierCases, bundleRoot, complexity, lambda }) {
  const rCount = retrievalResults.length;
  const recallAt3 = rCount ? round3(retrievalResults.reduce((s, r) => s + r.recallAt3, 0) / rCount) : 1;
  const mrr = rCount ? round3(retrievalResults.reduce((s, r) => s + r.rr, 0) / rCount) : 1;
  const zeroMissRate = rCount ? round3(retrievalResults.filter(r => !r.isMiss).length / rCount) : 1;
  const ceilingFitRate = rCount ? round3(retrievalResults.reduce((s, r) => s + r.ceilingFit, 0) / rCount) : 1;
  const retrievalScore = round2(100 * (0.40 * recallAt3 + 0.30 * mrr + 0.20 * zeroMissRate + 0.10 * ceilingFitRate));

  const bundleHints = learnMod.collectWorkspaceConceptHints(path.resolve(bundleRoot, '..', '..'));
  const stats = {
    userCorrection: { tp: 0, fp: 0, fn: 0, tn: 0 },
    pureOkfShell: { tp: 0, fp: 0, fn: 0, tn: 0 },
    conceptCitation: { tp: 0, fp: 0, fn: 0, tn: 0 }
  };
  const classifierFailures = [];

  for (const c of classifierCases) {
    let actual = false;
    if (c.task === 'userCorrection') {
      actual = learnMod.isUserCorrectionTurn(c.input);
    } else if (c.task === 'pureOkfShell') {
      actual = learnMod.isPureOkfShellCommand(c.input);
    } else if (c.task === 'conceptCitation') {
      actual = learnMod.hasConceptCitation(c.input, bundleHints);
    }
    const bucket = stats[c.task];
    if (!bucket) continue;
    if (actual && c.expected) bucket.tp++;
    else if (actual && !c.expected) bucket.fp++;
    else if (!actual && c.expected) bucket.fn++;
    else bucket.tn++;
    if (actual !== c.expected) {
      classifierFailures.push({ id: c.id, task: c.task, expected: c.expected, actual, input: c.input });
    }
  }

  const userCorrectionF1 = computeF1(stats.userCorrection.tp, stats.userCorrection.fp, stats.userCorrection.fn);
  const pureOkfShellF1 = computeF1(stats.pureOkfShell.tp, stats.pureOkfShell.fp, stats.pureOkfShell.fn);
  const conceptCitationF1 = computeF1(stats.conceptCitation.tp, stats.conceptCitation.fp, stats.conceptCitation.fn);
  const classifierScore = round2(100 * ((userCorrectionF1 + pureOkfShellF1 + conceptCitationF1) / 3));

  const rawCompositeScore = round2(0.55 * retrievalScore + 0.45 * classifierScore);
  const regularizedScore = round2(rawCompositeScore - lambda * complexity.normalizedComplexity);

  return {
    retrieval: {
      total: rCount,
      recallAt3,
      mrr,
      zeroMissRate,
      ceilingFitRate,
      retrievalScore,
      failures: retrievalResults.filter(r => r.recallAt3 < 1 || r.ceilingFit < 1)
    },
    classifier: {
      total: classifierCases.length,
      userCorrectionF1,
      pureOkfShellF1,
      conceptCitationF1,
      classifierScore,
      failures: classifierFailures
    },
    rawCompositeScore,
    regularizedScore
  };
}

function runEvaluation(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const lambda = Number.isFinite(options.lambda) ? options.lambda : 1.5;
  const retrievalDataset = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'evals', 'datasets', 'retrieval.json'), 'utf8')
  );
  const classifierDataset = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'evals', 'datasets', 'classifier.json'), 'utf8')
  );
  const bundleRoot = path.resolve(repoRoot, retrievalDataset.fixtureBundle);
  const workspaceRoot = path.resolve(bundleRoot, '..', '..');
  const concepts = queryMod.scanConcepts(bundleRoot, bundleRoot, workspaceRoot);
  const complexity = measureSuiteComplexity(repoRoot);

  const retrievalResults = retrievalDataset.cases.map(c => runRetrievalCase(c, bundleRoot, workspaceRoot, concepts));
  const splitNames = ['train', 'val', 'holdout', 'all'];
  const splits = {};
  for (const sp of splitNames) {
    const rSub = sp === 'all' ? retrievalResults : retrievalResults.filter(r => r.split === sp);
    const cSub = sp === 'all' ? classifierDataset.cases : classifierDataset.cases.filter(c => c.split === sp);
    splits[sp] = evaluateSplit({
      retrievalResults: rSub,
      classifierCases: cSub,
      bundleRoot,
      complexity,
      lambda
    });
  }

  return {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    lambda,
    complexity,
    splits
  };
}

function printHelp() {
  console.log(`
OKF Offline Golden Eval Runner
Usage: node scripts/eval-okf.js [options]

Options:
  --split <train|val|holdout|all>  Display/gate specific split (default: all)
  --lambda <num>                   Complexity penalty weight (default: 1.5)
  --min-score <num>                Fail (exit 1) if target split regularizedScore < num
  --save-baseline <path>           Write evaluation JSON snapshot to <path>
  --check-baseline <path>          Fail (exit 1) if val or holdout regresses past --tolerance
  --tolerance <num>                Allowed score jitter against baseline (default: 0.5)
  --json                           Emit full structured JSON report
  -h, --help                       Show this help message and exit
`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const isJson = args.includes('--json');
  const getVal = (flag) => {
    const idx = args.indexOf(flag);
    return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : null;
  };
  const splitArg = getVal('--split') || 'all';
  const lambdaArg = getVal('--lambda');
  const minScoreArg = getVal('--min-score');
  const saveBaseline = getVal('--save-baseline');
  const checkBaseline = getVal('--check-baseline');
  const tolerance = parseFloat(getVal('--tolerance') || '0.5');

  const report = runEvaluation({
    lambda: lambdaArg !== null ? parseFloat(lambdaArg) : 1.5
  });

  if (saveBaseline) {
    const absSave = path.resolve(saveBaseline);
    fs.mkdirSync(path.dirname(absSave), { recursive: true });
    fs.writeFileSync(absSave, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  let exitCode = 0;
  const checkMessages = [];
  if (minScoreArg !== null) {
    const minScore = parseFloat(minScoreArg);
    const target = report.splits[splitArg] || report.splits.all;
    if (target.regularizedScore < minScore) {
      exitCode = 1;
      checkMessages.push(`FAIL: ${splitArg} regularizedScore (${target.regularizedScore}) < --min-score (${minScore})`);
    }
  }
  if (checkBaseline && fs.existsSync(path.resolve(checkBaseline))) {
    const base = JSON.parse(fs.readFileSync(path.resolve(checkBaseline), 'utf8'));
    for (const sp of ['val', 'holdout']) {
      if (base.splits && base.splits[sp] && report.splits[sp]) {
        const delta = round2(report.splits[sp].regularizedScore - base.splits[sp].regularizedScore);
        if (delta < -tolerance) {
          exitCode = 1;
          checkMessages.push(`REGRESSION: ${sp} dropped by ${delta} (limit: -${tolerance})`);
        }
      }
    }
  }

  if (isJson) {
    console.log(JSON.stringify({ ...report, checkMessages, passed: exitCode === 0 }, null, 2));
    process.exit(exitCode);
  }

  console.log('==========================================================');
  console.log('OKF Golden Evaluation Scorecard');
  console.log('==========================================================');
  console.log(`Complexity: skillPrompt=${report.complexity.skillPromptBytes}B | classifierLines=${report.complexity.classifierLines} | norm=${report.complexity.normalizedComplexity} (lambda=${report.lambda})`);
  console.log('----------------------------------------------------------');
  const keys = splitArg === 'all' ? ['train', 'val', 'holdout', 'all'] : [splitArg];
  for (const k of keys) {
    const sp = report.splits[k];
    if (!sp) continue;
    console.log(`[${k.toUpperCase()}] Raw=${sp.rawCompositeScore} | Reg=${sp.regularizedScore} | Retrieval=${sp.retrieval.retrievalScore} (R@3=${sp.retrieval.recallAt3}, MRR=${sp.retrieval.mrr}, Ceil=${sp.retrieval.ceilingFitRate}) | Classifier=${sp.classifier.classifierScore} (CorrF1=${sp.classifier.userCorrectionF1}, ShellF1=${sp.classifier.pureOkfShellF1}, CiteF1=${sp.classifier.conceptCitationF1})`);
    for (const rf of sp.retrieval.failures) {
      console.log(`  ✗ retrieval [${rf.id}] ${rf.mode} "${rf.query}" -> matched=[${rf.matched.join(', ')}] expected=[${rf.expected.join(', ')}] bytes=${rf.outBytes}`);
    }
    for (const cf of sp.classifier.failures) {
      console.log(`  ✗ classifier [${cf.id}] ${cf.task}: expected=${cf.expected} actual=${cf.actual} input="${cf.input}"`);
    }
  }
  if (checkMessages.length > 0) {
    console.log('----------------------------------------------------------');
    for (const m of checkMessages) console.log(m);
  }
  console.log('==========================================================');
  process.exit(exitCode);
}

if (require.main === module) {
  main();
}

module.exports = {
  runEvaluation,
  measureSuiteComplexity
};
