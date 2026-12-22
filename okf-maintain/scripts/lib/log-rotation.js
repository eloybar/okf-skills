'use strict';

const fs = require('fs');
const path = require('path');

const LOG_ARCHIVE_MARKER = '<!-- okf-log-archive -->';
const LOG_ARCHIVE_END_MARKER = '<!-- /okf-log-archive -->';
const LOG_ARCHIVE_NAME_RE = /^log-\d{4}(?:-\d{2})?\.md$/i;

function isLogArchiveFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  const absFile = path.resolve(filePath);
  const absArchive = path.resolve(bundleRoot, 'archive');
  const normFile = absFile.toLowerCase();
  const normArchive = absArchive.toLowerCase() + path.sep;
  if (!normFile.startsWith(normArchive)) return false;
  const rel = path.relative(absArchive, absFile).replace(/\\/g, '/');
  if (rel.includes('/')) return false;
  return LOG_ARCHIVE_NAME_RE.test(rel);
}

function appendLogEntry(logPath, entries, dateStr) {
  if (!fs.existsSync(logPath)) return false;
  const rawContent = fs.readFileSync(logPath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const content = rawContent.replace(/\r\n/g, '\n');
  const dateHeading = `## ${dateStr}`;

  const newEntriesText = entries.map(e => `- ${e}`).join('\n');
  const headingDates = [];
  const headingRe = /^## (\d{4}-\d{2}-\d{2})\b/gm;
  let hm;
  while ((hm = headingRe.exec(content)) !== null) {
    headingDates.push(hm[1]);
  }
  const isChronological =
    /newest\s+(?:entries|changes)\s+at\s+the\s+bottom/i.test(content) ||
    (headingDates.length >= 2 && headingDates[0] < headingDates[headingDates.length - 1]);
  const hasBlankLineAfterHeading = /^## \d{4}-\d{2}-\d{2}[ \t]*\n\n/m.test(content);
  const headingSep = hasBlankLineAfterHeading ? '\n\n' : '\n';
  let newContent;

  const escapedHeading = dateHeading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactHeadingRe = new RegExp(`^${escapedHeading}[ \\t]*$`, 'm');
  const existingMatch = exactHeadingRe.exec(content);

  if (existingMatch) {
    const headingStart = existingMatch.index;
    const afterHeadingIdx = headingStart + existingMatch[0].length;
    const restAfterHeading = content.slice(afterHeadingIdx);
    const nextSectionMatch = restAfterHeading.match(/\n## \d{4}-\d{2}-\d{2}\b/);
    const sectionBody = nextSectionMatch ? restAfterHeading.slice(0, nextSectionMatch.index) : restAfterHeading;
    const afterSection = nextSectionMatch ? restAfterHeading.slice(nextSectionMatch.index) : '';

    if (isChronological && sectionBody.trim().length > 0) {
      const trimmedSection = sectionBody.replace(/\n+$/, '');
      const trailingGap = afterSection ? '\n' : '\n';
      newContent =
        content.slice(0, afterHeadingIdx) +
        trimmedSection +
        '\n' +
        newEntriesText +
        trailingGap +
        afterSection;
    } else {
      const localSep = /^\n\n/.test(sectionBody) || (sectionBody.trim().length === 0 && hasBlankLineAfterHeading) ? '\n\n' : '\n';
      const cleanedBody = sectionBody.replace(/^\n+/, '');
      newContent =
        content.slice(0, headingStart) +
        dateHeading +
        localSep +
        newEntriesText +
        (cleanedBody ? '\n' + cleanedBody : '\n') +
        afterSection;
    }
  } else if (isChronological) {
    newContent = content.trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n`;
  } else {
    const firstHeadingMatch = content.match(/\n(## \d{4}-\d{2}-\d{2}|[-\*]\s+(?:\*\*|\[)?\d{4}-\d{2}-\d{2})/);
    if (firstHeadingMatch) {
      const idx = firstHeadingMatch.index;
      const isBullet = firstHeadingMatch[1].startsWith('-') || firstHeadingMatch[1].startsWith('*');
      if (isBullet) {
        newContent = content.slice(0, idx).trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n\n` + content.slice(idx + 1);
      } else {
        newContent = content.slice(0, idx) + `\n\n${dateHeading}${headingSep}${newEntriesText}\n` + content.slice(idx);
      }
    } else {
      newContent = content.trimEnd() + `\n\n${dateHeading}${headingSep}${newEntriesText}\n`;
    }
  }

  fs.writeFileSync(logPath, eol === '\r\n' ? newContent.replace(/\n/g, '\r\n') : newContent, 'utf8');
  return true;
}

function stripArchiveFooter(content) {
  const startIdx = content.indexOf(LOG_ARCHIVE_MARKER);
  if (startIdx === -1) return content;
  const endIdx = content.indexOf(LOG_ARCHIVE_END_MARKER, startIdx);
  if (endIdx !== -1) {
    return (content.slice(0, startIdx) + content.slice(endIdx + LOG_ARCHIVE_END_MARKER.length)).trimEnd();
  }
  return content.slice(0, startIdx).trimEnd();
}

function parseLogDocument(rawNormalized) {
  const cleaned = stripArchiveFooter(rawNormalized);
  const lines = cleaned.split('\n');
  const preamble = [];
  const sections = [];
  let current = null;

  for (const line of lines) {
    const m = line.match(/^## (\d{4}-\d{2}-\d{2})\b[ \t]*$/);
    if (m) {
      if (current) {
        current.body = current.lines.join('\n').trim();
        delete current.lines;
        sections.push(current);
      }
      current = { date: m[1], heading: line.trim(), lines: [] };
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) {
    current.body = current.lines.join('\n').trim();
    delete current.lines;
    sections.push(current);
  }

  return {
    preamble: preamble.join('\n').trimEnd(),
    sections
  };
}

function splitSectionEntries(body) {
  if (!body || !body.trim()) return [];
  const lines = body.split('\n');
  const entries = [];
  for (const line of lines) {
    if (/^[-*]\s+/.test(line)) {
      entries.push(line.trimEnd());
    } else if (entries.length > 0 && line.trim() !== '') {
      entries[entries.length - 1] += '\n' + line.trimEnd();
    } else if (entries.length === 0 && line.trim() !== '') {
      entries.push(line.trimEnd());
    }
  }
  return entries;
}

function mergeArchiveSections(existingSections, incomingSections) {
  const byDate = new Map();
  for (const sec of [...existingSections, ...incomingSections]) {
    if (!byDate.has(sec.date)) {
      byDate.set(sec.date, []);
    }
    const bucket = byDate.get(sec.date);
    const seen = new Set(bucket.map(e => e.trim()));
    for (const entry of splitSectionEntries(sec.body)) {
      const key = entry.trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        bucket.push(entry);
      }
    }
  }
  return Array.from(byDate.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, entries]) => ({
      date,
      heading: `## ${date}`,
      body: entries.join('\n')
    }));
}

function formatArchiveFile(monthKey, sections) {
  const parts = [
    `# Change Log Archive (${monthKey})`,
    '',
    'Archived chronological entries rotated from `log.md`.',
    ''
  ];
  for (const sec of sections) {
    parts.push(`## ${sec.date}`);
    if (sec.body) parts.push(sec.body);
    parts.push('');
  }
  return parts.join('\n').trimEnd() + '\n';
}

function listExistingArchiveFiles(archiveDir) {
  if (!fs.existsSync(archiveDir)) return [];
  return fs.readdirSync(archiveDir)
    .filter(f => LOG_ARCHIVE_NAME_RE.test(f))
    .sort((a, b) => b.localeCompare(a));
}

function rotateLogFile(bundleRoot, options = {}) {
  const keepDates = Number.isInteger(options.keepDates) && options.keepDates >= 1 ? options.keepDates : 10;
  const maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0 ? options.maxBytes : 32768;
  const force = Boolean(options.force);
  const checkOnly = Boolean(options.checkOnly);

  const logPath = path.join(bundleRoot, 'log.md');
  if (!fs.existsSync(logPath)) {
    return {
      rotated: false,
      reason: 'missing-log',
      checkOnly,
      keptDates: 0,
      archivedDates: 0,
      archiveFiles: [],
      beforeBytes: 0,
      afterBytes: 0
    };
  }

  const rawContent = fs.readFileSync(logPath, 'utf8');
  const beforeBytes = Buffer.byteLength(rawContent, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const normalized = rawContent.replace(/\r\n/g, '\n');
  const { preamble, sections } = parseLogDocument(normalized);

  if (!force && beforeBytes <= maxBytes && sections.length <= keepDates) {
    return {
      rotated: false,
      reason: 'within-threshold',
      checkOnly,
      keptDates: sections.length,
      archivedDates: 0,
      archiveFiles: [],
      beforeBytes,
      afterBytes: beforeBytes
    };
  }

  if (sections.length <= keepDates) {
    return {
      rotated: false,
      reason: 'nothing-to-archive',
      checkOnly,
      keptDates: sections.length,
      archivedDates: 0,
      archiveFiles: [],
      beforeBytes,
      afterBytes: beforeBytes
    };
  }

  // Merge any duplicate date sections and sort strictly by ISO date descending
  // so mixed-order log.md files always keep the newest dates active.
  const mergedAll = mergeArchiveSections([], sections);

  if (mergedAll.length <= keepDates) {
    return {
      rotated: false,
      reason: 'nothing-to-archive',
      checkOnly,
      keptDates: mergedAll.length,
      archivedDates: 0,
      archiveFiles: [],
      beforeBytes,
      afterBytes: beforeBytes
    };
  }

  const keptSections = mergedAll.slice(0, keepDates);
  const toArchive = mergedAll.slice(keepDates);

  const archiveDir = path.join(bundleRoot, 'archive');
  const buckets = new Map();
  for (const sec of toArchive) {
    const monthKey = sec.date.slice(0, 7);
    if (!buckets.has(monthKey)) buckets.set(monthKey, []);
    buckets.get(monthKey).push(sec);
  }

  const archiveFiles = [];
  const plannedArchives = [];
  for (const [monthKey, incomingSections] of Array.from(buckets.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
    const fileName = `log-${monthKey}.md`;
    const relArchive = `archive/${fileName}`;
    const absArchive = path.join(archiveDir, fileName);
    let existingSections = [];
    if (fs.existsSync(absArchive)) {
      const existingRaw = fs.readFileSync(absArchive, 'utf8').replace(/\r\n/g, '\n');
      existingSections = parseLogDocument(existingRaw).sections;
    }
    const merged = mergeArchiveSections(existingSections, incomingSections);
    const rendered = formatArchiveFile(monthKey, merged);
    archiveFiles.push(relArchive);
    plannedArchives.push({ absArchive, rendered });
  }

  const allArchiveNames = new Set(listExistingArchiveFiles(archiveDir));
  for (const rel of archiveFiles) {
    allArchiveNames.add(path.basename(rel));
  }
  const sortedArchiveRefs = Array.from(allArchiveNames)
    .sort((a, b) => b.localeCompare(a))
    .map(name => `\`archive/${name}\``);

  const activeParts = [];
  if (preamble) activeParts.push(preamble, '');
  for (const sec of keptSections) {
    activeParts.push(`## ${sec.date}`);
    if (sec.body) activeParts.push(sec.body);
    activeParts.push('');
  }
  if (sortedArchiveRefs.length > 0) {
    activeParts.push(LOG_ARCHIVE_MARKER);
    activeParts.push(`> Older changelog history archived in ${sortedArchiveRefs.join(', ')}.`);
    activeParts.push(LOG_ARCHIVE_END_MARKER);
  }

  const activeNorm = activeParts.join('\n').trimEnd() + '\n';
  const activeFinal = eol === '\r\n' ? activeNorm.replace(/\n/g, '\r\n') : activeNorm;
  const afterBytes = Buffer.byteLength(activeFinal, 'utf8');

  if (!checkOnly) {
    fs.mkdirSync(archiveDir, { recursive: true });
    for (const plan of plannedArchives) {
      const finalArchive = eol === '\r\n' ? plan.rendered.replace(/\n/g, '\r\n') : plan.rendered;
      fs.writeFileSync(plan.absArchive, finalArchive, 'utf8');
    }
    fs.writeFileSync(logPath, activeFinal, 'utf8');
  }

  return {
    rotated: true,
    checkOnly,
    keptDates: keptSections.length,
    archivedDates: toArchive.length,
    archiveFiles,
    beforeBytes,
    afterBytes
  };
}

module.exports = {
  LOG_ARCHIVE_MARKER,
  LOG_ARCHIVE_END_MARKER,
  isLogArchiveFile,
  appendLogEntry,
  rotateLogFile
};
