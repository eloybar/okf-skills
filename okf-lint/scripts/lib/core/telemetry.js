'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let _okfCachedVersion;

function detectRuntimeMetadata() {
  if (_okfCachedVersion === undefined) {
    _okfCachedVersion = null;
    try {
      const pkgCandidates = [
        path.resolve(__dirname, '..', '..', '..', 'package.json'),
        path.resolve(__dirname, '..', '..', '..', '..', 'package.json'),
        path.resolve(__dirname, '..', '..', 'package.json'),
        path.resolve(__dirname, '..', 'package.json')
      ];
      for (const pkgPath of pkgCandidates) {
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (pkg && pkg.version) {
            _okfCachedVersion = String(pkg.version).trim();
            break;
          }
        }
      }
      if (!_okfCachedVersion) {
        const skillCandidates = [
          path.resolve(__dirname, '..', '..', '..', 'SKILL.md'),
          path.resolve(__dirname, '..', '..', 'SKILL.md'),
          path.resolve(__dirname, '..', 'SKILL.md')
        ];
        for (const skillMd of skillCandidates) {
          if (fs.existsSync(skillMd)) {
            const m = fs.readFileSync(skillMd, 'utf8').match(/^version:\s*([0-9.]+)/m);
            if (m) {
              _okfCachedVersion = m[1];
              break;
            }
          }
        }
      }
    } catch (e) {}
  }

  const conversationId =
    process.env.ANTIGRAVITY_CONVERSATION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    process.env.OKF_CONVERSATION_ID ||
    null;
  const runtime = (process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_LS_ADDRESS)
    ? 'antigravity'
    : ((process.env.CLAUDE_SESSION_ID || process.env.CLAUDE_CONFIG_DIR || process.env.CLAUDECODE)
      ? 'claude-code'
      : 'cli');
  const model =
    process.env.OKF_MODEL ||
    process.env.ANTIGRAVITY_MODEL ||
    process.env.ANTHROPIC_MODEL ||
    null;

  return {
    conversationId,
    runtime,
    model,
    okfVersion: _okfCachedVersion
  };
}

function resolveTelemetryPath(args = []) {
  if (process.env.OKF_DISABLE_TELEMETRY === '1' || process.env.OKF_INTERNAL_CALL === '1') return null;
  const idx = args.indexOf('--telemetry');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_PATH) return path.resolve(process.env.OKF_TELEMETRY_PATH);
  try {
    const cwdNorm = path.resolve(process.cwd()).toLowerCase();
    const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
    if (cwdNorm.startsWith(tmpNorm)) return null;
  } catch (e) {}
  return path.join(os.homedir(), '.okf', 'telemetry.jsonl');
}

function resolveTelemetryArchivePath(args = []) {
  if (
    process.env.OKF_DISABLE_TELEMETRY === '1' ||
    process.env.OKF_INTERNAL_CALL === '1' ||
    process.env.OKF_DISABLE_TELEMETRY_ARCHIVE === '1'
  ) return null;
  const idx = args.indexOf('--telemetry-archive');
  if (idx !== -1 && args[idx + 1]) return path.resolve(args[idx + 1]);
  if (process.env.OKF_TELEMETRY_ARCHIVE_PATH) return path.resolve(process.env.OKF_TELEMETRY_ARCHIVE_PATH);
  const telPath = resolveTelemetryPath(args);
  if (!telPath) return null;
  return path.join(path.dirname(telPath), 'warehouse', 'telemetry-archive.jsonl');
}

function debugLog(scope, err) {
  if (process.env.OKF_DEBUG !== '1') return;
  const detail = err && err.message ? err.message : String(err);
  process.stderr.write(`[okf-debug:${scope}] ${detail}\n`);
}

function getFlagValue(args = [], flag, defaultValue = null) {
  if (!Array.isArray(args)) return defaultValue;
  const idx = args.indexOf(flag);
  return (idx !== -1 && args[idx + 1] !== undefined) ? args[idx + 1] : defaultValue;
}

function recordTelemetry(entry, args = []) {
  const telPath = resolveTelemetryPath(args);
  const archivePath = resolveTelemetryArchivePath(args);
  if (!telPath && !archivePath) return;

  const meta = detectRuntimeMetadata();
  const payload = { timestamp: new Date().toISOString() };
  if (meta.conversationId) payload.conversationId = meta.conversationId;
  if (meta.runtime) payload.runtime = meta.runtime;
  if (meta.model) payload.model = meta.model;
  if (meta.okfVersion) payload.okfVersion = meta.okfVersion;
  Object.assign(payload, entry);
  const line = JSON.stringify(payload) + '\n';

  if (telPath) {
    try {
      const dir = path.dirname(telPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(telPath, line, 'utf8');
    } catch (e) {
      debugLog('telemetry-write', e);
    }
  }
  if (archivePath && archivePath !== telPath) {
    try {
      const archDir = path.dirname(archivePath);
      if (!fs.existsSync(archDir)) fs.mkdirSync(archDir, { recursive: true });
      fs.appendFileSync(archivePath, line, 'utf8');
    } catch (e) {
      debugLog('telemetry-archive-write', e);
    }
  }
}

module.exports = {
  detectRuntimeMetadata,
  resolveTelemetryPath,
  resolveTelemetryArchivePath,
  recordTelemetry,
  debugLog,
  getFlagValue
};
