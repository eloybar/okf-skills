const fs = require('fs');
const { tokenizeSearchQuery, stemToken } = require('./search-ranker.js');

function parseLogSections(logContent) {
  if (!logContent || typeof logContent !== 'string') return [];
  const lines = logContent.replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let current = null;

  for (const line of lines) {
    const hm = line.match(/^## (\d{4}-\d{2}-\d{2})\b([^\r\n]*)$/);
    if (hm) {
      if (current) sections.push(current);
      current = {
        date: hm[1],
        heading: line.trim(),
        entries: []
      };
      continue;
    }
    if (!current) continue;
    if (/^[-*]\s+/.test(line)) {
      current.entries.push(line.trimEnd());
    } else if (/^\s+\S/.test(line) && current.entries.length > 0) {
      current.entries[current.entries.length - 1] += '\n' + line.trimEnd();
    }
  }
  if (current) sections.push(current);

  sections.sort((a, b) => b.date.localeCompare(a.date));
  return sections;
}

function formatRecentLogBlock(logPath, limit = 5, maxBytes = 4000) {
  if (!logPath || !fs.existsSync(logPath)) {
    return { found: false, dateCount: 0, entryCount: 0, text: '' };
  }
  const sections = parseLogSections(fs.readFileSync(logPath, 'utf8')).slice(0, Math.max(1, limit));
  if (sections.length === 0) {
    return { found: false, dateCount: 0, entryCount: 0, text: '' };
  }

  const headerPlaceholder = (dCount) => `=== OKF RECENT LOG (${dCount} date(s)) ===\n`;
  const truncNotice = '... [Truncated at log budget; pass --full or higher --budget]';
  const truncNoticeBytes = Buffer.byteLength('\n' + truncNotice, 'utf8');
  const outBlocks = [];
  let usedBytes = Buffer.byteLength(headerPlaceholder(sections.length), 'utf8');
  let entryCount = 0;
  let shownDates = 0;
  let truncated = false;

  for (const sec of sections) {
    const secHeader = `\n${sec.heading}`;
    const secHeaderBytes = Buffer.byteLength(secHeader + '\n', 'utf8');
    if (entryCount > 0 && usedBytes + secHeaderBytes + truncNoticeBytes > maxBytes) {
      truncated = true;
      break;
    }
    const keptEntries = [];
    let secBytes = secHeaderBytes;
    for (const entry of sec.entries) {
      const eBytes = Buffer.byteLength(entry + '\n', 'utf8');
      if (entryCount > 0 && usedBytes + secBytes + eBytes + truncNoticeBytes > maxBytes) {
        truncated = true;
        break;
      }
      keptEntries.push(entry);
      secBytes += eBytes;
      entryCount++;
    }
    if (keptEntries.length > 0) {
      outBlocks.push(`${secHeader}\n${keptEntries.join('\n')}`);
      usedBytes += secBytes;
      shownDates++;
    }
    if (truncated) break;
  }

  if (truncated) {
    outBlocks.push(`\n${truncNotice}`);
  }
  const text = `${headerPlaceholder(shownDates)}${outBlocks.join('\n')}`;
  return { found: entryCount > 0, dateCount: shownDates, entryCount, text };
}

function searchLogSections(logPath, rawSearchString, maxMatches = 8, maxBytes = 2500) {
  if (!logPath || !fs.existsSync(logPath) || !rawSearchString || typeof rawSearchString !== 'string') {
    return { found: false, matches: [], text: '' };
  }
  const sections = parseLogSections(fs.readFileSync(logPath, 'utf8'));
  if (sections.length === 0) {
    return { found: false, matches: [], text: '' };
  }

  const needle = rawSearchString.toLowerCase().trim();
  const tokens = tokenizeSearchQuery(rawSearchString);
  const stems = Array.from(new Set(tokens.map(stemToken).filter(s => s && s.length >= 3)));
  const scored = [];

  for (const sec of sections) {
    for (const entry of sec.entries) {
      const lower = entry.toLowerCase();
      let score = 0;
      if (needle && lower.includes(needle)) score += 20;
      let tokenHits = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) tokenHits++;
      }
      if (tokenHits > 0) score += tokenHits * 5;
      if (tokens.length > 1 && tokenHits === tokens.length) score += 10;

      if (score === 0 && stems.length > 0) {
        const entryWords = lower.match(/[a-z0-9]{2,}/g) || [];
        const entryStemSet = new Set(entryWords.map(stemToken));
        let stemHits = 0;
        for (const st of stems) {
          if (entryStemSet.has(st)) stemHits++;
        }
        const minStems = stems.length === 1 ? 1 : Math.max(2, Math.ceil(stems.length * 0.5));
        if (stemHits >= minStems) score += stemHits * 3;
      }

      if (score > 0) {
        scored.push({ date: sec.date, entry, score });
      }
    }
  }

  if (scored.length === 0) {
    return { found: false, matches: [], text: '' };
  }

  scored.sort((a, b) => (b.score - a.score) || b.date.localeCompare(a.date));
  const top = scored.slice(0, maxMatches);
  const header = `=== MATCHING LOG ENTRIES (${top.length} match(es)) ===`;
  const lines = [header];
  let usedBytes = Buffer.byteLength(header + '\n', 'utf8');
  const rendered = [];

  for (const m of top) {
    const body = m.entry.replace(/^[-*]\s+/, '').trim();
    const line = `- [${m.date}] ${body}`;
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    if (rendered.length > 0 && usedBytes + lineBytes > maxBytes) break;
    lines.push(line);
    usedBytes += lineBytes;
    rendered.push(m);
  }

  return { found: rendered.length > 0, matches: rendered, text: lines.join('\n') };
}

module.exports = {
  parseLogSections,
  formatRecentLogBlock,
  searchLogSections
};
