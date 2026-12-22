'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function sanitizeTextForPublicEval(text, extraTokens = []) {
  if (!text || typeof text !== 'string') return '';
  let out = text;

  // Redact drive URIs and Windows/POSIX home paths
  out = out.replace(/file:\/\/\/[A-Za-z]:\/[^\s)"']+/g, 'file:///workspace/webapp/file');
  out = out.replace(/[A-Za-z]:\\Users\\[^\\/\s"']+/gi, 'C:\\Users\\jdoe');
  out = out.replace(/[A-Za-z]:\/Users\/[^/\s"']+/gi, 'C:/Users/jdoe');
  out = out.replace(/\/(?:Users|home)\/[^/\s"']+/g, '/home/jdoe');

  // Redact RFC 1918 private LAN IPv4 addresses
  out = out.replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '192.0.2.10');

  // Redact non-synthetic UUIDs
  out = out.replace(
    /\b(?!00000000-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '00000000-0000-4000-8000-000000000001'
  );

  const tokens = new Set(extraTokens.filter(t => t && t.length >= 4));
  try {
    const username = os.userInfo().username;
    if (username && username.length >= 4 && !['user', 'root', 'admin', 'runner'].includes(username.toLowerCase())) {
      tokens.add(username);
    }
  } catch (e) {}

  for (const tok of tokens) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), 'jdoe');
  }

  return out;
}

function mineEvalCandidates({ entries = [], outPath, extraTokens = [] }) {
  const retrievalCandidates = [];
  const correctionCandidates = [];
  const seenRetrieval = new Set();
  const seenCorrection = new Set();

  for (const e of entries) {
    if (!e || !e.isSubstantive) continue;
    const wsTokens = [...extraTokens];
    if (e.inferredWorkspace) {
      const wsBase = path.basename(e.inferredWorkspace.replace(/\\+/g, '/'));
      if (wsBase && wsBase.length >= 5 && wsBase.toLowerCase() !== 'okf-skills') {
        wsTokens.push(wsBase);
      }
    }

    const misses = (e.friction && Array.isArray(e.friction.queryMisses)) ? e.friction.queryMisses : [];
    for (const m of misses) {
      if (!m || !m.missedTarget) continue;
      const sanitizedTarget = sanitizeTextForPublicEval(m.missedTarget, wsTokens);
      const key = `${m.mode || 'file'}|${sanitizedTarget.toLowerCase()}`;
      if (seenRetrieval.has(key)) continue;
      seenRetrieval.add(key);
      retrievalCandidates.push({
        mode: m.mode || 'file',
        query: sanitizedTarget,
        sourceSplit: e.split || 'train',
        reviewStatus: 'needs_label'
      });
    }

    const corrs = Array.isArray(e.userCorrections) ? e.userCorrections : [];
    for (const u of corrs) {
      if (!u || !u.excerpt) continue;
      const sanitizedExcerpt = sanitizeTextForPublicEval(u.excerpt, wsTokens);
      const key = sanitizedExcerpt.toLowerCase().slice(0, 80);
      if (seenCorrection.has(key)) continue;
      seenCorrection.add(key);
      correctionCandidates.push({
        task: 'userCorrection',
        input: sanitizedExcerpt,
        expected: true,
        sourceSplit: e.split || 'train',
        reviewStatus: 'needs_label'
      });
    }
  }

  const payload = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    note: 'Review and manually verify labels before promoting any candidate into evals/datasets/.',
    retrievalCandidates: retrievalCandidates.slice(0, 50),
    correctionCandidates: correctionCandidates.slice(0, 50)
  };

  if (outPath) {
    const dir = path.dirname(outPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
  return payload;
}

module.exports = {
  sanitizeTextForPublicEval,
  mineEvalCandidates
};
