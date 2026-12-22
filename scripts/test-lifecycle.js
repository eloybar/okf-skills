'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testsDir = path.join(__dirname, 'tests');
const testFiles = fs.readdirSync(testsDir)
  .filter(f => f.endsWith('.test.js'))
  .sort()
  .map(f => path.join(testsDir, f));

if (testFiles.length === 0) {
  console.error('No *.test.js suites found under scripts/tests/.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
  stdio: 'inherit'
});

process.exit(typeof result.status === 'number' ? result.status : 1);
