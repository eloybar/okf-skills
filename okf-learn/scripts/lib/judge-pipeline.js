'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const OKF_ATTRIBUTIONS = [
  'helped',
  'neutral',
  'hurt_noise',
  'hurt_stale',
  'absent_needed',
  'absent_not_needed'
];

const ROOT_CAUSE_BUCKETS = [
  'skill_tooling',
  'steering_or_hooks',
  'bundle_gap',
  'non_okf'
];

function getJudgmentsPath(warehouseDir) {
  return path.join(warehouseDir, 'judgments.jsonl');
}

function loadJudgments(warehouseDir) {
  const jPath = getJudgmentsPath(warehouseDir);
  const out = [];
  if (!fs.existsSync(jPath)) return out;
  try {
    const raw = fs.readFileSync(jPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && parsed.conversationId) out.push(parsed);
      } catch (e) {}
    }
  } catch (e) {}
  return out;
}

function validateJudgment(judgment) {
  const errors = [];
  if (!judgment || typeof judgment !== 'object') {
    return { valid: false, errors: ['Judgment must be an object.'] };
  }
  if (!judgment.conversationId || typeof judgment.conversationId !== 'string') {
    errors.push('Missing or invalid conversationId.');
  }
  if (!OKF_ATTRIBUTIONS.includes(judgment.okfAttribution)) {
    errors.push(`Invalid okfAttribution '${judgment.okfAttribution}'. Expected one of: ${OKF_ATTRIBUTIONS.join(', ')}.`);
  }
  if (!ROOT_CAUSE_BUCKETS.includes(judgment.rootCauseBucket)) {
    errors.push(`Invalid rootCauseBucket '${judgment.rootCauseBucket}'. Expected one of: ${ROOT_CAUSE_BUCKETS.join(', ')}.`);
  }
  const conf = Number(judgment.confidence);
  if (!Number.isFinite(conf) || conf < 0 || conf > 1) {
    errors.push(`Invalid confidence '${judgment.confidence}'. Expected number in [0, 1].`);
  }
  return { valid: errors.length === 0, errors };
}

function recordJudgment(warehouseDir, judgment) {
  const check = validateJudgment(judgment);
  if (!check.valid) {
    throw new Error(`Invalid judgment: ${check.errors.join(' ')}`);
  }
  if (!fs.existsSync(warehouseDir)) {
    fs.mkdirSync(warehouseDir, { recursive: true });
  }
  const normalized = {
    timestamp: new Date().toISOString(),
    conversationId: String(judgment.conversationId),
    okfAttribution: judgment.okfAttribution,
    rootCauseBucket: judgment.rootCauseBucket,
    confidence: Math.round(Number(judgment.confidence) * 1000) / 1000,
    missedKnowledge: judgment.missedKnowledge ? String(judgment.missedKnowledge).slice(0, 400) : '',
    suggestedAction: judgment.suggestedAction ? String(judgment.suggestedAction).slice(0, 400) : '',
    judgeModel: judgment.judgeModel ? String(judgment.judgeModel) : 'unspecified'
  };
  const jPath = getJudgmentsPath(warehouseDir);
  fs.appendFileSync(jPath, JSON.stringify(normalized) + '\n', 'utf8');
  return normalized;
}

function isHighFrictionEntry(e) {
  const fr = e.friction || {};
  const eff = e.efficacy || {};
  return Boolean(
    (Array.isArray(e.userCorrections) && e.userCorrections.length > 0) ||
    Number(eff.reworkEdits || 0) > 0 ||
    (Array.isArray(fr.queryMisses) && fr.queryMisses.length > 0) ||
    (e.gateCompliance && e.gateCompliance.scorePercent < 100) ||
    (Array.isArray(fr.truncatedQueries) && fr.truncatedQueries.length > 0) ||
    (Array.isArray(fr.contextBloat) && fr.contextBloat.length > 0)
  );
}

function buildJudgePacket(entry, stratum) {
  const eff = entry.efficacy || {};
  const fr = entry.friction || {};
  const packet = {
    conversationId: entry.conversationId,
    stratum,
    transcriptFormat: entry.transcriptFormat,
    inferredWorkspace: entry.inferredWorkspace,
    stepCount: entry.stepCount,
    userTurnCount: entry.userTurnCount,
    durationMinutes: entry.durationMinutes,
    efficacyScore: entry.efficacyScore,
    gateCompliance: entry.gateCompliance,
    efficacy: {
      readsBeforeFirstEdit: eff.readsBeforeFirstEdit,
      filesModified: eff.filesModified,
      reworkEdits: eff.reworkEdits,
      okfContextBytes: eff.okfContextBytes,
      injectedConcepts: (eff.injectedConcepts || []).slice(0, 10),
      conceptUtilizationRate: eff.conceptUtilizationRate,
      hasOkfBundleInWorkspace: eff.hasOkfBundleInWorkspace,
      usedOkf: eff.usedOkf
    },
    friction: {
      queryMisses: (fr.queryMisses || []).slice(0, 5),
      contextBloatCount: (fr.contextBloat || []).length,
      truncatedQueriesCount: (fr.truncatedQueries || []).length,
      slowCommandsCount: (fr.slowCommands || []).length,
      toolErrors: fr.toolErrors
    },
    userCorrectionExcerpts: (entry.userCorrections || []).slice(0, 3).map(u => u.excerpt),
    judgePrompt:
      'Evaluate how OKF knowledge tooling affected this coding session. Return STRICT JSON only with keys: ' +
      `conversationId ("${entry.conversationId}"), ` +
      `okfAttribution (${OKF_ATTRIBUTIONS.map(v => `"${v}"`).join(' | ')}), ` +
      `rootCauseBucket (${ROOT_CAUSE_BUCKETS.map(v => `"${v}"`).join(' | ')}), ` +
      'confidence (0.0 to 1.0), missedKnowledge (concise string), suggestedAction (concise string).'
  };
  return packet;
}

function buildStratifiedJudgeQueue({ entries = [], judgments = [], limit = 10 }) {
  const judgedIds = new Set(judgments.map(j => String(j.conversationId)));
  const pool = entries.filter(e => e && e.isSubstantive && !judgedIds.has(String(e.conversationId)));

  const highFriction = [];
  const okfClean = [];
  const nonOkfBaseline = [];

  for (const e of pool) {
    if (isHighFrictionEntry(e)) {
      highFriction.push(e);
    } else if (e.efficacy && e.efficacy.usedOkf) {
      okfClean.push(e);
    } else {
      nonOkfBaseline.push(e);
    }
  }

  // Sort high friction by lowest efficacyScore first (highest diagnostic value)
  highFriction.sort((a, b) => (a.efficacyScore || 0) - (b.efficacyScore || 0));

  const maxLimit = Math.max(1, limit);
  const hfQuota = Math.max(1, Math.round(maxLimit * 0.6));
  const cleanQuota = Math.max(0, Math.round(maxLimit * 0.2));
  const nonOkfQuota = Math.max(0, maxLimit - hfQuota - cleanQuota);

  const selected = [];
  const pushFrom = (arr, quota, stratum) => {
    for (const item of arr) {
      if (selected.length >= maxLimit || quota <= 0) break;
      selected.push(buildJudgePacket(item, stratum));
      quota--;
    }
  };

  pushFrom(highFriction, hfQuota, 'high_friction');
  pushFrom(okfClean, cleanQuota, 'okf_clean');
  pushFrom(nonOkfBaseline, nonOkfQuota, 'non_okf_baseline');

  // Fill remaining slots if any stratum was sparse
  if (selected.length < maxLimit) {
    const usedIds = new Set(selected.map(p => p.conversationId));
    for (const [arr, stratum] of [
      [highFriction, 'high_friction'],
      [okfClean, 'okf_clean'],
      [nonOkfBaseline, 'non_okf_baseline']
    ]) {
      for (const item of arr) {
        if (selected.length >= maxLimit) break;
        if (usedIds.has(item.conversationId)) continue;
        usedIds.add(item.conversationId);
        selected.push(buildJudgePacket(item, stratum));
      }
    }
  }

  return {
    totalUnjudged: pool.length,
    strataAvailable: {
      high_friction: highFriction.length,
      okf_clean: okfClean.length,
      non_okf_baseline: nonOkfBaseline.length
    },
    packets: selected
  };
}

function runExternalJudge({ packets = [], judgeCmd, warehouseDir }) {
  const recorded = [];
  const errors = [];
  for (const packet of packets) {
    const res = spawnSync(judgeCmd, {
      input: JSON.stringify(packet),
      shell: true,
      encoding: 'utf8',
      timeout: 60000
    });
    if (res.status !== 0) {
      errors.push({
        conversationId: packet.conversationId,
        error: `Judge command exited with status ${res.status}: ${String(res.stderr || '').trim().slice(0, 200)}`
      });
      continue;
    }
    const rawOut = String(res.stdout || '').trim();
    try {
      const jsonMatch = rawOut.match(/\{[\s\S]*\}/);
      const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawOut);
      if (!parsed.conversationId) parsed.conversationId = packet.conversationId;
      recorded.push(recordJudgment(warehouseDir, parsed));
    } catch (e) {
      errors.push({
        conversationId: packet.conversationId,
        error: e.message
      });
    }
  }
  return { recorded, errors };
}

module.exports = {
  OKF_ATTRIBUTIONS,
  ROOT_CAUSE_BUCKETS,
  getJudgmentsPath,
  loadJudgments,
  validateJudgment,
  recordJudgment,
  buildStratifiedJudgeQueue,
  runExternalJudge
};
