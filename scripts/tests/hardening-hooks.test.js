'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const {
  REPO_ROOT,
  createTempDir,
  initGitRepo,
  cleanupDir
} = require('./helpers.js');

/**
 * Write an array of JSONL transcript records into a temp test file.
 */
function writeJsonlRecords(dir, name, records) {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return filePath;
}

test('hook-stop-gate exempts steering notices, guards stop loops, resolves ancestor bundles, and nudges unmaintained ops turns', () => {
  const tmp = createTempDir('okf-stop-gate-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    const nestedDir = path.join(tmp, 'services', 'gateway');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway/index.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = {};\n', 'utf8');
    // Outdated steering file (must NOT block Stop gate!)
    fs.writeFileSync(
      path.join(tmp, 'CLAUDE.md'),
      '# Acme App\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    // 1. Ancestor bundle lookup from nested directory
    const found = stopGate.findClosestOkfBundle(nestedDir);
    assert.ok(found, 'Must resolve ancestor docs/okf bundle');
    assert.equal(path.resolve(found.bundleDir), path.resolve(bundleRoot));
    assert.equal(path.resolve(found.workspaceRoot), path.resolve(tmp));

    // 2. Outdated steering warning alone does NOT block Claude or Antigravity
    assert.equal(stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: nestedDir } }).block, false);
    assert.equal(stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: nestedDir } }).block, false);

    // 3. Transcript with remote ops command and no OKF update nudges
    const opsTranscript = writeJsonlRecords(tmp, 'ops-session.jsonl', [
      { type: 'user', message: { content: 'Check the gateway daemon status' } },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }]
        }
      }
    ]);
    const opsBlock = stopGate.evaluateStopGate({
      runtime: 'claude',
      payload: { cwd: tmp, transcript_path: opsTranscript }
    });
    assert.equal(opsBlock.block, true, 'Unmaintained remote/ops command must nudge Stop gate');

    // 4. Loop guards always allow exit
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: opsTranscript, stop_hook_active: true } }).block,
      false
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcript_path: opsTranscript, continuationActive: true } }).block,
      false
    );

    // 5. Updating okf/ or running maintain.js clears the ops nudge
    const maintainedTranscript = writeJsonlRecords(tmp, 'ops-maintained.jsonl', [
      { type: 'user', message: { content: 'Check the gateway daemon status' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
            { type: 'tool_use', name: 'Edit', input: { file_path: path.join(bundleRoot, 'concepts', 'gateway.md') } }
          ]
        }
      }
    ]);
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: maintainedTranscript } }).block,
      false
    );

    // 6. Simple 1-command Q&A turn does not nudge
    const qaTranscript = writeJsonlRecords(tmp, 'qa-session.jsonl', [
      { type: 'user', message: { content: 'List JS files' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls services/gateway' } }] }
      }
    ]);
    assert.equal(
      stopGate.inspectCurrentTurnForUnmaintainedOps(qaTranscript).shouldNudge,
      false
    );

    // 7. Real code drift DOES block even when steering notice is also present
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = { changed: true };\n', 'utf8');
    const driftBlock = stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp } });
    assert.equal(driftBlock.block, true, 'Real drift warnings must block Stop gate');
    assert.ok(driftBlock.reason.includes('1 warning(s)'), `Unexpected drift reason: ${driftBlock.reason}`);

    // 8. Antigravity camelCase transcriptPath support with USER_INPUT + PLANNER_RESPONSE
    fs.writeFileSync(path.join(nestedDir, 'index.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['checkout', '--', 'services/gateway/index.js'], { cwd: tmp, stdio: 'ignore' });
    const agOpsTranscript = writeJsonlRecords(tmp, 'ag-ops-session.jsonl', [
      { type: 'USER_INPUT', content: '<USER_REQUEST>Check gateway daemon status</USER_REQUEST>' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }]
      }
    ]);
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agOpsTranscript } }).block,
      true,
      'Antigravity transcriptPath with unmaintained remote ops must nudge Stop gate'
    );
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agOpsTranscript, continuationActive: true } }).block,
      false,
      'Antigravity continuationActive must bypass Stop gate'
    );
    const agMaintainedTranscript = writeJsonlRecords(tmp, 'ag-ops-maintained.jsonl', [
      { type: 'USER_INPUT', content: '<USER_REQUEST>Check gateway daemon status</USER_REQUEST>' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
          { name: 'edit_file', args: { Path: path.join(bundleRoot, 'concepts', 'gateway.md') } }
        ]
      }
    ]);
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'antigravity', payload: { cwd: tmp, transcriptPath: agMaintainedTranscript } }).block,
      false,
      'Antigravity edit_file targeting okf/ must clear unmaintained-ops nudge'
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate exempts pure VCS/heredoc commands, ignores Stop hook feedback turns, and forwards session_id telemetry', () => {
  const tmp = createTempDir('okf-stop-gate-vcs-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.mkdirSync(path.join(tmp, 'services'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    const writeTurn = (name, cmd, extraRecords = []) => {
      return writeJsonlRecords(tmp, name, [
        { type: 'user', message: { content: 'Commit the documentation changes' } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] } },
        ...extraRecords
      ]);
    };

    // 1. Pure git add + git commit heredoc mentioning RPort, ssh, docker, kubectl
    const commitHeredoc = [
      'cd /acme/webapp; git add docs/okf && git commit -q -F - <<\'E\'',
      'docs: update gateway notes',
      '',
      'Mentions RPort tunnel, ssh access, docker logs, and kubectl rollout.',
      'E'
    ].join('\n');
    const tCommit = writeTurn('commit-heredoc.jsonl', commitHeredoc);
    const resCommit = stopGate.inspectCurrentTurnForUnmaintainedOps(tCommit);
    assert.equal(resCommit.shouldNudge, false, 'Pure git commit heredoc mentioning ops keywords must not nudge');
    assert.equal(resCommit.hasRemoteOrOpsCommand, false);
    assert.equal(resCommit.nonOkfShellCalls, 0);
    assert.equal(
      stopGate.evaluateStopGate({ runtime: 'claude', payload: { cwd: tmp, transcript_path: tCommit } }).block,
      false
    );

    // 2. Inline git commit -m and gh pr create mentioning ops keywords
    const tInlineGit = writeTurn('inline-git.jsonl', 'git commit -m "fix ssh and kubectl reconnect"');
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tInlineGit).shouldNudge, false);
    const tGh = writeTurn('gh-pr.jsonl', 'gh pr create --title "rport fix" --body "systemctl restart note"');
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tGh).shouldNudge, false);

    // 3. Mixed git commit -m "fix ssh" && echo done (and heredoc commit followed by && echo ok)
    const tMixedEcho = writeTurn('mixed-echo.jsonl', 'git commit -m "fix ssh" && echo done');
    const resMixedEcho = stopGate.inspectCurrentTurnForUnmaintainedOps(tMixedEcho);
    assert.equal(resMixedEcho.hasRemoteOrOpsCommand, false);
    assert.equal(resMixedEcho.shouldNudge, false);
    const tHeredocEcho = writeTurn(
      'heredoc-echo.jsonl',
      'git commit -F - <<\'E\'\nMentions rport and ssh\nE\necho ok'
    );
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tHeredocEcho).hasRemoteOrOpsCommand, false);
    const tHeredocChained = writeTurn(
      'heredoc-chained.jsonl',
      'git commit -F - <<\'E\' && echo ok\nMentions rport and ssh\nE'
    );
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tHeredocChained).hasRemoteOrOpsCommand, false);

    // 4. Real ops via python heredoc must still nudge
    const tPyHeredoc = writeTurn(
      'py-heredoc.jsonl',
      'cd /acme/ops; python - <<\'E\'\nsys.path.insert(0, "rport-server")\nprint("check")\nE'
    );
    const resPyHeredoc = stopGate.inspectCurrentTurnForUnmaintainedOps(tPyHeredoc);
    assert.equal(resPyHeredoc.hasRemoteOrOpsCommand, true, 'Python heredoc referencing rport-server must flag ops');
    assert.equal(resPyHeredoc.shouldNudge, true);

    // 5. Command substitution inside git and chained ops must still nudge
    const tCmdSub = writeTurn('git-cmdsub.jsonl', 'git commit -m "$(ssh ops@192.0.2.10 hostname)"');
    const resCmdSub = stopGate.inspectCurrentTurnForUnmaintainedOps(tCmdSub);
    assert.equal(resCmdSub.hasRemoteOrOpsCommand, true, 'Command substitution running ssh inside git must flag ops');
    assert.equal(resCmdSub.shouldNudge, true);
    const tChainedOps = writeTurn('git-chained-ops.jsonl', 'git commit -m "docs" && systemctl restart gateway');
    const resChainedOps = stopGate.inspectCurrentTurnForUnmaintainedOps(tChainedOps);
    assert.equal(resChainedOps.hasRemoteOrOpsCommand, true, 'Chained systemctl after git commit must flag ops');
    assert.equal(resChainedOps.shouldNudge, true);

    // 6. Stop hook feedback: user record without isMeta must be ignored as a real user turn
    const tStopFeedback = writeTurn(
      'stop-feedback.jsonl',
      'ssh ops@192.0.2.10 "systemctl status gateway"',
      [{ type: 'user', message: { content: 'Stop hook feedback:\n[OKF Stop Gate] This turn ran operational/troubleshooting shell commands.' } }]
    );
    const resStopFeedback = stopGate.inspectCurrentTurnForUnmaintainedOps(tStopFeedback);
    assert.equal(resStopFeedback.hasRemoteOrOpsCommand, true, 'Stop hook feedback without isMeta must not reset the real turn');
    assert.equal(resStopFeedback.shouldNudge, true);

    // 7. Telemetry propagation: session_id flows to okf-lint as OKF_CONVERSATION_ID
    const telFile = path.join(tmp, 'telemetry.jsonl');
    const cleanEnv = { ...process.env, OKF_TELEMETRY_PATH: telFile };
    delete cleanEnv.OKF_DISABLE_TELEMETRY;
    delete cleanEnv.OKF_INTERNAL_CALL;
    delete cleanEnv.OKF_CONVERSATION_ID;
    delete cleanEnv.ANTIGRAVITY_CONVERSATION_ID;
    delete cleanEnv.CLAUDE_SESSION_ID;
    const expectedSessionId = '00000000-0000-4000-8000-000000000099';
    const evalRes = stopGate.evaluateStopGate({
      runtime: 'claude',
      payload: { cwd: tmp, session_id: expectedSessionId },
      env: cleanEnv
    });
    assert.equal(evalRes.block, false);
    assert.ok(fs.existsSync(telFile), 'Expected okf-lint telemetry file to be written');
    const telEntries = fs.readFileSync(telFile, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
    const lintEntry = telEntries.find(e => e.skill === 'okf-lint');
    assert.ok(lintEntry, 'Expected an okf-lint telemetry entry');
    assert.equal(lintEntry.conversationId, expectedSessionId, 'Stop hook must forward session_id as OKF_CONVERSATION_ID');
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate returns Claude JSON block on exit 0, skips background commands, and thresholds read-only ops', () => {
  const tmp = createTempDir('okf-stop-gate-json-');
  try {
    initGitRepo(tmp, 'main');
    const bundleRoot = path.join(tmp, 'docs', 'okf');
    fs.mkdirSync(path.join(bundleRoot, 'concepts'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'services'), { recursive: true });
    fs.writeFileSync(
      path.join(bundleRoot, 'index.md'),
      '---\nokf_version: 0.2\n---\n\n# Index\n\n## Concepts\n- [Gateway](concepts/gateway.md)\n',
      'utf8'
    );
    fs.writeFileSync(path.join(bundleRoot, 'log.md'), '# Change Log\n', 'utf8');
    fs.writeFileSync(
      path.join(bundleRoot, 'concepts', 'gateway.md'),
      '---\ntype: Service\ntitle: Gateway\ndescription: API gateway.\nresource: services/gateway.js\ngenerated:\n  by: human:jdoe\n  at: 2026-12-20T00:00:00Z\n---\n\n# Gateway\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = {};\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmp, stdio: 'ignore' });

    const stopGatePath = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js');
    const stopGate = require(stopGatePath);

    // 1. Claude CLI protocol: clean workspace exits 0 with empty stdout/stderr
    const cleanRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(cleanRun.status, 0);
    assert.equal(cleanRun.stdout, '');
    assert.equal(cleanRun.stderr, '');

    // 2. Claude CLI protocol: drifted workspace exits 0 with JSON block on stdout and empty stderr
    fs.writeFileSync(path.join(tmp, 'services', 'gateway.js'), 'module.exports = { changed: true };\n', 'utf8');
    const claudeDriftRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(claudeDriftRun.status, 0, 'Claude Stop hook must exit 0 when returning JSON block');
    assert.equal(claudeDriftRun.stderr, '', 'Claude Stop hook must not write block reason to stderr');
    const claudePayload = JSON.parse(claudeDriftRun.stdout);
    assert.equal(claudePayload.decision, 'block');
    assert.ok(claudePayload.reason.includes('[OKF Stop Gate]'));

    // 3. Antigravity CLI protocol: drifted workspace exits 0 with decision: 'continue'
    const agDriftRun = spawnSync(process.execPath, [stopGatePath, '--runtime', 'antigravity'], {
      input: JSON.stringify({ cwd: tmp }),
      encoding: 'utf8'
    });
    assert.equal(agDriftRun.status, 0);
    const agPayload = JSON.parse(agDriftRun.stdout);
    assert.equal(agPayload.decision, 'continue');
    assert.ok(agPayload.reason.includes('[OKF Stop Gate]'));

    // Restore clean tree for transcript checks
    execFileSync('git', ['checkout', '--', 'services/gateway.js'], { cwd: tmp, stdio: 'ignore' });

    // 4. Backgrounded Claude and Antigravity commands are skipped
    const bgClaude = writeJsonlRecords(tmp, 'bg-claude.jsonl', [
      { type: 'user', message: { content: 'Restart the gateway when quiet' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'systemctl restart gateway && journalctl -u gateway', run_in_background: true }
          }]
        }
      }
    ]);
    const bgClaudeRes = stopGate.inspectCurrentTurnForUnmaintainedOps(bgClaude);
    assert.equal(bgClaudeRes.shouldNudge, false);
    assert.equal(bgClaudeRes.hasRemoteOrOpsCommand, false);
    assert.equal(bgClaudeRes.readonlyOpsCalls, 0);
    assert.equal(bgClaudeRes.nonOkfShellCalls, 0);

    const bgAg = writeJsonlRecords(tmp, 'bg-ag.jsonl', [
      { type: 'USER_INPUT', content: '<USER_REQUEST>Restart gateway daemon</USER_REQUEST>' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'systemctl restart gateway', IsDaemon: true } }]
      }
    ]);
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(bgAg).shouldNudge, false);

    // 5. Single read-only inspection calls do not nudge
    const roJournal = writeJsonlRecords(tmp, 'ro-journal.jsonl', [
      { type: 'user', message: { content: 'Check recent logs' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'cat > check.sh <<\'E\'\njournalctl -u gateway --since "5 min ago"\nE\npython runner.py check.sh' }
          }]
        }
      }
    ]);
    const roJournalRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roJournal);
    assert.equal(roJournalRes.hasRemoteOrOpsCommand, false);
    assert.equal(roJournalRes.readonlyOpsCalls, 1);
    assert.equal(roJournalRes.shouldNudge, false);

    const roSystemctl = writeJsonlRecords(tmp, 'ro-systemctl.jsonl', [
      { type: 'user', message: { content: 'Check service status' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'systemctl --no-pager status gateway' } }] }
      }
    ]);
    const roSystemctlRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roSystemctl);
    assert.equal(roSystemctlRes.hasRemoteOrOpsCommand, false);
    assert.equal(roSystemctlRes.readonlyOpsCalls, 1);
    assert.equal(roSystemctlRes.shouldNudge, false);

    const roDocker = writeJsonlRecords(tmp, 'ro-docker.jsonl', [
      { type: 'user', message: { content: 'Tail container logs' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'docker logs gateway --tail 50' } }] }
      }
    ]);
    const roDockerRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roDocker);
    assert.equal(roDockerRes.hasRemoteOrOpsCommand, false);
    assert.equal(roDockerRes.readonlyOpsCalls, 1);
    assert.equal(roDockerRes.shouldNudge, false);

    // 6. Two read-only inspection calls in one turn DO nudge
    const roTwoCalls = writeJsonlRecords(tmp, 'ro-two.jsonl', [
      { type: 'user', message: { content: 'Investigate gateway logs and status' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'journalctl -u gateway --since "5 min ago"' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'systemctl status gateway' } }
          ]
        }
      }
    ]);
    const roTwoRes = stopGate.inspectCurrentTurnForUnmaintainedOps(roTwoCalls);
    assert.equal(roTwoRes.hasRemoteOrOpsCommand, false);
    assert.equal(roTwoRes.readonlyOpsCalls, 2);
    assert.equal(roTwoRes.shouldNudge, true);

    // 7. Mixed read-only + mutating command in heredoc and docker exec DO nudge immediately
    const mixedHeredoc = writeJsonlRecords(tmp, 'mixed-heredoc.jsonl', [
      { type: 'user', message: { content: 'Restart gateway' } },
      {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'cat > rs.sh <<\'E\'\nP=$(systemctl show -p MainPID --value gateway)\nsystemctl restart gateway\nE\npython runner.py rs.sh' }
          }]
        }
      }
    ]);
    const mixedHeredocRes = stopGate.inspectCurrentTurnForUnmaintainedOps(mixedHeredoc);
    assert.equal(mixedHeredocRes.hasRemoteOrOpsCommand, true);
    assert.equal(mixedHeredocRes.shouldNudge, true);

    const dockerExec = writeJsonlRecords(tmp, 'docker-exec.jsonl', [
      { type: 'user', message: { content: 'Shell into gateway container' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'docker exec gateway sh' } }] }
      }
    ]);
    const dockerExecRes = stopGate.inspectCurrentTurnForUnmaintainedOps(dockerExec);
    assert.equal(dockerExecRes.hasRemoteOrOpsCommand, true);
    assert.equal(dockerExecRes.shouldNudge, true);

    // 8. Chained lint + read-only ops command is not exempted as a simple OKF command
    const chainedOkfReadonly = writeJsonlRecords(tmp, 'chained-okf-ro.jsonl', [
      { type: 'user', message: { content: 'Lint and check logs' } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node okf-lint/scripts/lint.js && journalctl -u gateway' } }] }
      }
    ]);
    const chainedRes = stopGate.inspectCurrentTurnForUnmaintainedOps(chainedOkfReadonly);
    assert.equal(chainedRes.hasRemoteOrOpsCommand, false);
    assert.equal(chainedRes.readonlyOpsCalls, 1);
    assert.equal(chainedRes.nonOkfShellCalls, 1);
    assert.equal(chainedRes.shouldNudge, false);
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-stop-gate handles multiline VCS commits, PR payload heredocs, and pure local read-only shell turns', () => {
  const tmp = createTempDir('okf-stop-gate-fp-');
  try {
    const stopGate = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-stop-gate.js'));

    // 1. Multiline double-quoted git commit -m with variable assignment and line continuation mentioning ops keywords
    const multilineCommitCmd = [
      'cd /acme/webapp && T="Co-Authored-By: Acme Bot <bot@example.invalid>" && \\',
      'git add docs/okf && git commit -q -m "docs(okf): update gateway incident notes',
      '',
      'Summarizes the power-loss review over rport and ssh.',
      '',
      '$T" && git status --short'
    ].join('\n');
    const tMultiCommit = writeJsonlRecords(tmp, 'multiline-commit.jsonl', [
      { type: 'user', message: { content: 'Commit the documentation updates' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: multilineCommitCmd } }] } }
    ]);
    const multiRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tMultiCommit);
    assert.equal(multiRes.hasRemoteOrOpsCommand, false, 'Multiline git commit -m mentioning rport/ssh must not flag ops');
    assert.equal(multiRes.nonOkfShellCalls, 0, 'Pure VCS + var assignment + continuation must not increment nonOkfShellCalls');
    assert.equal(multiRes.shouldNudge, false);

    // 2. Azure DevOps PR submission with cat > pr.py payload heredoc mentioning rport health check
    const azPrCmd = [
      'cd /acme/scratchpad',
      "cat > pr.py <<'EOF'",
      'import json',
      "d = '''Documentation only.",
      'Mentions the 2-hourly rport health check and ssh diagnostics.',
      "'''",
      'json.dump({"title": "docs: update notes", "description": d}, open("pr.json", "w"))',
      'EOF',
      'python pr.py',
      'az rest --method post --url "https://example.invalid/_apis/git/repositories/webapp/pullrequests?api-version=7.0" --body @pr.json',
      'az repos pr show --id 42 --query "{status:status}" -o json'
    ].join('\n');
    const tAzPr = writeJsonlRecords(tmp, 'az-pr.jsonl', [
      { type: 'user', message: { content: 'Create a pull request' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: azPrCmd } }] } }
    ]);
    const azPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tAzPr);
    assert.equal(azPrRes.hasRemoteOrOpsCommand, false, 'PR payload heredoc mentioning rport/ssh must not flag ops');
    assert.equal(azPrRes.shouldNudge, false);

    // 3. Plain data heredoc (pr.md) + gh pr create --body-file
    const mdPrCmd = [
      "cat > pr.md <<'EOF'",
      'Notes on ssh connectivity and rport tunnel timeout handling.',
      'EOF',
      'gh pr create --title "docs: notes" --body-file pr.md'
    ].join('\n');
    const tMdPr = writeJsonlRecords(tmp, 'md-pr.jsonl', [
      { type: 'user', message: { content: 'Open PR' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: mdPrCmd } }] } }
    ]);
    const mdPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tMdPr);
    assert.equal(mdPrRes.hasRemoteOrOpsCommand, false, 'Plain .md heredoc mentioning ops words must not flag ops');
    assert.equal(mdPrRes.shouldNudge, false);

    // 4. 5+ pure local read-only shell commands in one turn must not nudge
    const tLocalRo = writeJsonlRecords(tmp, 'local-ro.jsonl', [
      { type: 'user', message: { content: 'Inspect unstaged docs folders' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ls -la docs/' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'grep -ni "gateway" docs/okf/index.md | head -20' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'cat docs/okf/log.md | wc -l' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'head -20 README.md' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'for d in api web; do git status --short "$d" | sed \'s/^?? //\' | awk \'{print}\'; done' } }
          ]
        }
      }
    ]);
    const localRoRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tLocalRo);
    assert.equal(localRoRes.hasRemoteOrOpsCommand, false);
    assert.equal(localRoRes.nonOkfShellCalls, 0, 'Pure local read-only commands must not count toward nonOkfShellCalls');
    assert.equal(localRoRes.shouldNudge, false);

    // 5. Negative guards: 4 non-readonly python calls still nudge
    const tFourPy = writeJsonlRecords(tmp, 'four-py.jsonl', [
      { type: 'user', message: { content: 'Run checks' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'python script1.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script2.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script3.py' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'python script4.py' } }
          ]
        }
      }
    ]);
    const fourPyRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tFourPy);
    assert.equal(fourPyRes.nonOkfShellCalls, 4);
    assert.equal(fourPyRes.shouldNudge, true);

    // 6. Negative guards: sed -i and > write redirect are NOT pure local read-only
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand("sed -i 's/foo/bar/' file.txt"), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('echo hi > out.txt'), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('find . -name "*.tmp" -delete'), false);
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand('echo $(python probe.py)'), false);

    // 7. Negative guard: PR heredoc that executes subprocess ssh or systemctl restart still flags ops
    const evilPrCmd = [
      "cat > pr.py <<'EOF'",
      'import subprocess',
      'subprocess.run(["ssh", "ops@192.0.2.10", "hostname"])',
      'EOF',
      'az repos pr show --id 12'
    ].join('\n');
    const tEvilPr = writeJsonlRecords(tmp, 'evil-pr.jsonl', [
      { type: 'user', message: { content: 'Run PR helper' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: evilPrCmd } }] } }
    ]);
    const evilPrRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tEvilPr);
    assert.equal(evilPrRes.hasRemoteOrOpsCommand, true, 'PR heredoc invoking subprocess ssh must still flag ops');
    assert.equal(evilPrRes.shouldNudge, true);

    // 8. Shell writes/edits targeting okf/*.md mark maintainedInTurn = true (parity with Edit/Write)
    const shellCatOkfCmd = [
      'cd /acme/webapp',
      "cat > docs/okf/concepts/incident.md <<'EOF'",
      '# Incident',
      'EOF',
      "python - <<'EOF'",
      'p = "docs/okf/log.md"',
      's = open(p, encoding="utf-8").read()',
      'open(p, "w", encoding="utf-8").write(s + "\\n- Fixed\\n")',
      'EOF'
    ].join('\n');
    const tShellCatOkf = writeJsonlRecords(tmp, 'shell-cat-okf.jsonl', [
      { type: 'user', message: { content: 'Check staging and document incident' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } },
            { type: 'tool_use', name: 'Bash', input: { command: shellCatOkfCmd } }
          ]
        }
      }
    ]);
    const shellCatOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tShellCatOkf);
    assert.equal(shellCatOkfRes.maintainedInTurn, true, 'Bash cat > docs/okf/*.md and python open(..., "w") must set maintainedInTurn');
    assert.equal(shellCatOkfRes.shouldNudge, false);

    const shellSedOkfCmd = "sed -i '10s/.*/Updated line 1\\n  line 2/' docs/okf/concepts/gateway.md";
    const tShellSedOkf = writeJsonlRecords(tmp, 'shell-sed-okf.jsonl', [
      { type: 'user', message: { content: 'Verify ssh and update notes' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "id"' } },
            { type: 'tool_use', name: 'Bash', input: { command: shellSedOkfCmd } }
          ]
        }
      }
    ]);
    const shellSedOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tShellSedOkf);
    assert.equal(shellSedOkfRes.maintainedInTurn, true, 'Multiline sed -i targeting okf/*.md must set maintainedInTurn');
    assert.equal(shellSedOkfRes.shouldNudge, false);

    // 9. Negative guard: read-only cat okf/index.md + ops must NOT set maintainedInTurn
    const tReadOnlyOkf = writeJsonlRecords(tmp, 'shell-read-okf.jsonl', [
      { type: 'user', message: { content: 'Check docs and server' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Bash', input: { command: 'cat docs/okf/index.md > /tmp/idx.txt' } },
            { type: 'tool_use', name: 'Bash', input: { command: 'ssh ops@192.0.2.10 "systemctl status gateway"' } }
          ]
        }
      }
    ]);
    const readOnlyOkfRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tReadOnlyOkf);
    assert.equal(readOnlyOkfRes.maintainedInTurn, false, 'Reading docs/okf/index.md must not set maintainedInTurn');
    assert.equal(readOnlyOkfRes.shouldNudge, true);

    // 10. Ops keywords in directory paths, filenames, grep patterns, or ssh-keygen must NOT trigger false positives
    const envCommitCmd = [
      'PW=$(sed -nE "s/^TOKEN=//p" /acme/rport-server/.env.local | tr -d "\\r")',
      'git commit -q -F - -- docs/okf <<"E"',
      'docs: update gateway notes',
      'E'
    ].join('\n');
    const tEnvCommit = writeJsonlRecords(tmp, 'env-commit.jsonl', [
      { type: 'user', message: { content: 'Check for secrets and commit docs' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: envCommitCmd } }] } }
    ]);
    const envCommitRes = stopGate.inspectCurrentTurnForUnmaintainedOps(tEnvCommit);
    assert.equal(envCommitRes.hasRemoteOrOpsCommand, false, 'Reading /acme/rport-server/.env.local via sed must not flag ops');
    assert.equal(envCommitRes.shouldNudge, false);

    const inspectOpsNamedFilesCmd = [
      'cd /acme/tools; git status -sb | head; ls -la rport-server rport-server/okf;',
      'cat rport-joining/rport.sh | head -50;',
      'grep -rliE "pairing|rport-installer|rport\\.exe" .'
    ].join(' ');
    assert.equal(stopGate.isPureLocalReadonlyInspectionCommand(inspectOpsNamedFilesCmd), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation(inspectOpsNamedFilesCmd), false);
    const tInspectOpsNamedFiles = writeJsonlRecords(tmp, 'inspect-ops-named-files.jsonl', [
      { type: 'user', message: { content: 'Inspect local repo scripts' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: inspectOpsNamedFilesCmd } }] } }
    ]);
    assert.equal(stopGate.inspectCurrentTurnForUnmaintainedOps(tInspectOpsNamedFiles).shouldNudge, false);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('ssh-keygen -lf /acme/.ssh/id_ed25519.pub'), false);
    assert.equal(stopGate.isPureVcsOrOkfShellCommand('node okf-query/scripts/query.js --file docs/rport-server.md'), true);

    // 11. Negative guards: wrapped/subshell/backtick ops invocations and mutating docker still flag ops
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('sudo /usr/bin/ssh ops@192.0.2.10 "systemctl status gateway"'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('bash -c "kubectl rollout restart deploy/web"'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('echo `ssh ops@192.0.2.10 id`'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('docker logs api'), false);
    assert.equal(stopGate.commandHasReadonlyOpsInvocation('docker logs api'), true);
    assert.equal(stopGate.commandHasRemoteOrOpsInvocation('docker exec -it api sh'), true);
  } finally {
    cleanupDir(tmp);
  }
});

test('hook-session-start detects steering/hook/v0.1 drift silently on clean/non-OKF repos for Claude and Antigravity', () => {
  const tmpNonOkf = createTempDir('okf-ss-none-');
  const tmpClean = createTempDir('okf-ss-clean-');
  const tmpClaude = createTempDir('okf-ss-claude-');
  const tmpAg = createTempDir('okf-ss-ag-');
  const tmpHome = createTempDir('okf-ss-home-');
  const sessionStartScript = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-session-start.js');
  const { evaluateSessionStart } = require(sessionStartScript);
  const { bootstrapWorkspace } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'bootstrap.js'));
  const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const skillsStubRoot = path.join(tmpHome, '.agents', 'skills');

  try {
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-query', 'scripts', 'query.js'), '', 'utf8');
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts', 'maintain.js'), '', 'utf8');

    const isolatedEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };
    delete isolatedEnv.CLAUDE_CONFIG_DIR;

    // 1. Non-OKF repo is completely silent on both runtimes
    const noneRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpNonOkf },
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    assert.equal(noneRes.hasDrift, false);
    assert.equal(noneRes.message, null);
    const agNoneStdout = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'antigravity'], {
      input: JSON.stringify({ cwd: tmpNonOkf }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    assert.equal(agNoneStdout, '{}');
    const claudeNoneStdout = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonOkf }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    assert.equal(claudeNoneStdout, '');

    // 2. Clean bootstrapped OKF repo reports no drift
    initGitRepo(tmpClean, 'main');
    bootstrapWorkspace({
      workspaceRoot: tmpClean,
      runtime: 'claude',
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    const cleanRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpClean },
      homeDir: tmpHome,
      skillsRoot: skillsStubRoot
    });
    assert.equal(cleanRes.hasDrift, false);

    // 3. Outdated CLAUDE.md + missing git hook reports drift while skipping user-global Claude hook
    initGitRepo(tmpClaude, 'main');
    fs.mkdirSync(path.join(tmpClaude, 'okf'), { recursive: true });
    fs.writeFileSync(path.join(tmpClaude, 'okf', 'index.md'), '---\nokf_version: 0.2\n---\n\n# Acme\n', 'utf8');
    fs.writeFileSync(path.join(tmpClaude, 'okf', 'log.md'), '# Log\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpClaude, 'CLAUDE.md'),
      '# Acme\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const customProfileDir = path.join(tmpHome, '.claude-work');
    installHooks({
      workspaceRoot: tmpClaude,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });
    const claudeDrift = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: tmpClaude },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(claudeDrift.hasDrift, true);
    assert.ok(claudeDrift.message.includes('CLAUDE.md outdated'));
    assert.ok(claudeDrift.message.includes('git hook not installed'));
    assert.ok(claudeDrift.message.includes('okf-maintain --bootstrap'));
    assert.ok(!claudeDrift.message.includes('claude hook not installed'), 'User-global Claude hook must not be reported as drift');

    // 4. Antigravity multi-root workspacePaths with legacy v0.1 bundle + outdated AGENTS.md
    initGitRepo(tmpAg, 'main');
    fs.mkdirSync(path.join(tmpAg, 'docs', 'okf'), { recursive: true });
    fs.writeFileSync(path.join(tmpAg, 'docs', 'okf', 'index.md'), '# Legacy v0.1 Index\n', 'utf8');
    fs.writeFileSync(path.join(tmpAg, 'docs', 'okf', 'log.md'), '# Log\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpAg, 'AGENTS.md'),
      '# Acme Worker\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const agOutRaw = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'antigravity'], {
      input: JSON.stringify({ workspacePaths: [tmpNonOkf, tmpAg] }),
      encoding: 'utf8',
      env: isolatedEnv
    });
    const agOut = JSON.parse(agOutRaw);
    assert.ok(Array.isArray(agOut.injectSteps) && agOut.injectSteps.length === 1);
    const agMsg = agOut.injectSteps[0].systemMessage && agOut.injectSteps[0].systemMessage.systemMessage;
    assert.ok(typeof agMsg === 'string' && agMsg.includes('legacy v0.1 bundle'));
    assert.ok(agMsg.includes('AGENTS.md outdated'));
  } finally {
    cleanupDir(tmpNonOkf);
    cleanupDir(tmpClean);
    cleanupDir(tmpClaude);
    cleanupDir(tmpAg);
    cleanupDir(tmpHome);
  }
});

test('hook-session-start resolves custom Claude profiles and handles nested Git bundles cleanly', () => {
  const tmpHome = createTempDir('okf-ss-prof-home-');
  const tmpNonGit = createTempDir('okf-ss-prof-nongit-');
  const tmpParent = createTempDir('okf-ss-parent-repo-');
  const sessionStartScript = path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hook-session-start.js');
  const { evaluateSessionStart } = require(sessionStartScript);
  const { bootstrapWorkspace, resolveClaudeProfileDir } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'bootstrap.js'));
  const { installHooks } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const skillsStubRoot = path.join(tmpHome, '.agents', 'skills');
  const customProfileDir = path.join(tmpHome, '.claude-work');

  try {
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-query', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-query', 'scripts', 'query.js'), '', 'utf8');
    fs.writeFileSync(path.join(skillsStubRoot, 'okf-maintain', 'scripts', 'maintain.js'), '', 'utf8');

    installHooks({
      workspaceRoot: tmpNonGit,
      targets: ['claude'],
      scope: 'user',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir
    });

    // 1. Custom profile via env.CLAUDE_CONFIG_DIR (CLI subprocess, no homeDir override)
    bootstrapWorkspace({
      workspaceRoot: tmpNonGit,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    const profEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, CLAUDE_CONFIG_DIR: customProfileDir };
    const cliEnvOut = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonGit }),
      encoding: 'utf8',
      env: profEnv
    });
    assert.equal(cliEnvOut, '', 'CLAUDE_CONFIG_DIR user-global hook must suppress false "claude hook not installed" warning');

    // 2. Custom profile inferred from payload.transcript_path even when CLAUDE_CONFIG_DIR is unset
    const unsetEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };
    delete unsetEnv.CLAUDE_CONFIG_DIR;
    const transcriptInProfile = path.join(
      customProfileDir,
      'projects',
      'acme',
      '00000000-0000-4000-8000-000000000001.jsonl'
    );
    const cliTranscriptOut = execFileSync(process.execPath, [sessionStartScript, '--runtime', 'claude'], {
      input: JSON.stringify({ cwd: tmpNonGit, transcript_path: transcriptInProfile }),
      encoding: 'utf8',
      env: unsetEnv
    });
    assert.equal(cliTranscriptOut, '', 'transcript_path inside custom profile must resolve user-global Claude hook');

    // 3. Custom profile inferred from scriptDir when env and explicit homeDir are unset
    const inferredFromScript = resolveClaudeProfileDir({
      hasExplicitHome: false,
      env: {},
      transcriptPath: null,
      scriptDir: path.join(customProfileDir, 'skills', 'okf-maintain', 'scripts', 'lib')
    });
    assert.equal(path.resolve(inferredFromScript), path.resolve(customProfileDir));

    // 4. Nested OKF bundle inside a clean parent Git repo is completely silent
    initGitRepo(tmpParent, 'main');
    bootstrapWorkspace({
      workspaceRoot: tmpParent,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    const nestedCaseDir = path.join(tmpParent, 'cases', 'nested-case');
    fs.mkdirSync(path.join(nestedCaseDir, 'okf'), { recursive: true });
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'index.md'), '---\nokf_version: 0.2\n---\n\n# Nested Case\n', 'utf8');
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'log.md'), '# Log\n', 'utf8');

    const nestedCleanRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedCleanRes.hasDrift, false, 'Clean nested bundle inside bootstrapped parent Git repo must stay silent');
    assert.equal(nestedCleanRes.message, null);

    // 5. Nested bundle when parent CLAUDE.md is outdated reports parent repo drift (not nested CLAUDE.md/git hook)
    fs.writeFileSync(
      path.join(tmpParent, 'CLAUDE.md'),
      '# Acme Repo\n\n## Knowledge Bundle / OKF\nOld notice.\n\n<!-- okf-steering-version: 1.7.0 -->\n',
      'utf8'
    );
    const nestedParentDrift = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedParentDrift.hasDrift, true);
    assert.ok(nestedParentDrift.message.includes('CLAUDE.md outdated'));
    assert.ok(nestedParentDrift.message.includes(path.basename(tmpParent)));
    assert.ok(!nestedParentDrift.message.includes('CLAUDE.md missing'));
    assert.ok(!nestedParentDrift.message.includes('git hook not installed'));

    // 6. Nested legacy v0.1 bundle inside clean parent Git repo flags only legacy v0.1
    bootstrapWorkspace({
      workspaceRoot: tmpParent,
      runtime: 'claude',
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    fs.writeFileSync(path.join(nestedCaseDir, 'okf', 'index.md'), '# Legacy Nested Index\n', 'utf8');
    const nestedLegacyRes = evaluateSessionStart({
      runtime: 'claude',
      payload: { cwd: nestedCaseDir },
      homeDir: tmpHome,
      claudeConfigDir: customProfileDir,
      skillsRoot: skillsStubRoot
    });
    assert.equal(nestedLegacyRes.hasDrift, true);
    assert.ok(nestedLegacyRes.message.includes('legacy v0.1 bundle'));
    assert.ok(!nestedLegacyRes.message.includes('CLAUDE.md missing'));
    assert.ok(!nestedLegacyRes.message.includes('git hook not installed'));
  } finally {
    cleanupDir(tmpHome);
    cleanupDir(tmpNonGit);
    cleanupDir(tmpParent);
  }
});

test('hooks templates match hooks-installer exports and skip out-of-workspace PreToolUse paths', () => {
  const {
    CLAUDE_HOOKS_TEMPLATE,
    ANTIGRAVITY_HOOKS_TEMPLATE
  } = require(path.join(REPO_ROOT, 'okf-maintain', 'scripts', 'lib', 'hooks-installer.js'));
  const claudeTplFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'templates', 'hooks', 'claude-settings.hooks.json'), 'utf8')
  );
  const agTplFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'templates', 'hooks', 'antigravity-hooks.json'), 'utf8')
  );

  assert.deepEqual(claudeTplFile, CLAUDE_HOOKS_TEMPLATE, 'templates/hooks/claude-settings.hooks.json must match CLAUDE_HOOKS_TEMPLATE');
  assert.deepEqual(agTplFile, ANTIGRAVITY_HOOKS_TEMPLATE, 'templates/hooks/antigravity-hooks.json must match ANTIGRAVITY_HOOKS_TEMPLATE');

  const claudePreToolCmd = CLAUDE_HOOKS_TEMPLATE.hooks.PreToolUse[0].hooks[0].command;
  const agPreToolCmd = ANTIGRAVITY_HOOKS_TEMPLATE['okf-enforcement'].PreToolUse[0].hooks[0].command;
  assert.ok(claudePreToolCmd.includes('path.relative(cwd,path.resolve(cwd,p))'), 'Claude PreToolUse hook must guard out-of-workspace paths');
  assert.ok(agPreToolCmd.includes('path.relative(cwd,path.resolve(cwd,p))'), 'Antigravity PreToolUse hook must guard out-of-workspace paths');
});
