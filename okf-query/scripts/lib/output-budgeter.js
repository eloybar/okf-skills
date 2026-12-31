const {
  extractCasePreservedTerms,
  expandCompoundSubTokens
} = require('./search-ranker.js');

const MAX_CONCEPT_CHARS = 12000;
const MAX_FULL_SEARCH_BODY_CHARS = 32000;
const MAX_FILE_FULL_CONCEPTS = 3;
const MAX_SEARCH_FULL_CONCEPTS = 5;
const MAX_DISPLAYED_MATCHES = 10;

function sliceToUtf8Bytes(str, maxBytes) {
  if (!str || maxBytes <= 0) return '';
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  let low = 0;
  let high = Math.min(str.length, maxBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // Avoid splitting a UTF-16 surrogate pair
  if (low > 0 && low < str.length) {
    const code = str.charCodeAt(low - 1);
    if (code >= 0xd800 && code <= 0xdbff) low--;
  }
  let cut = str.slice(0, low);
  // Prefer breaking cleanly on a newline near the end of the slice
  const lastNl = cut.lastIndexOf('\n');
  if (lastNl > Math.floor(low * 0.78)) {
    cut = cut.slice(0, lastNl);
  }
  return cut;
}

function buildBoundedToc(sections, maxTocBytes) {
  const headings = sections
    .filter(s => s.heading !== '(Introduction)')
    .map(s => '  ' + s.heading);
  if (headings.length === 0) return '';
  const fullToc = headings.join('\n');
  if (Buffer.byteLength(fullToc, 'utf8') <= maxTocBytes) return fullToc;
  const kept = [];
  let used = 0;
  for (let i = 0; i < headings.length; i++) {
    const lineBytes = Buffer.byteLength(headings[i] + '\n', 'utf8');
    if (kept.length > 0 && used + lineBytes + 32 > maxTocBytes) {
      kept.push(`  ... (+${headings.length - i} more sections)`);
      break;
    }
    kept.push(headings[i]);
    used += lineBytes;
  }
  return kept.join('\n');
}

function formatConceptBody(concept, maxBytes = MAX_CONCEPT_CHARS, options = {}) {
  const {
    forceFull = false,
    isMultiSearchFull = false,
    searchKeyword = null,
    rawSearchString = '',
    searchTokens = []
  } = options;

  const trimmed = concept.body.trim();
  const trimmedBytes = Buffer.byteLength(trimmed, 'utf8');
  if ((forceFull && !isMultiSearchFull) || trimmedBytes <= maxBytes) {
    return trimmed;
  }

  const lines = trimmed.split(/\r?\n/);
  const sections = [];
  let current = { heading: '(Introduction)', lines: [] };
  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line)) {
      if (current.lines.length > 0 || current.heading !== '(Introduction)') {
        sections.push(current);
      }
      current = { heading: line.trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0) sections.push(current);

  const maxTocBytes = Math.max(240, Math.min(1400, Math.floor(maxBytes * 0.25)));
  const toc = buildBoundedToc(sections, maxTocBytes);

  if (searchKeyword) {
    const subToks = extractCasePreservedTerms(rawSearchString).flatMap(expandCompoundSubTokens);
    const allSectionTokens = Array.from(new Set([...searchTokens, ...subToks]));

    let matchingSections = sections
      .map((s, order) => {
        const headLower = s.heading.toLowerCase();
        const bodyLower = s.lines.join('\n').toLowerCase();
        let score = 0;
        if (headLower.includes(searchKeyword)) score += 20;
        else if (bodyLower.includes(searchKeyword)) score += 10;
        for (const tok of allSectionTokens) {
          if (headLower.includes(tok)) score += 3;
          else if (bodyLower.includes(tok)) score += 1;
        }
        return { section: s, order, score };
      })
      .filter(item => item.score > 0);

    if (matchingSections.length > 0) {
      matchingSections.sort((a, b) => (b.score - a.score) || (a.order - b.order));
      const prefix = `[Concept Outline (${concept.relativePath})]\n${toc}\n\n[Matching Sections for "${rawSearchString}"]\n`;
      const suffix = `\n\n(Note: Showing matching sections from ${concept.relativePath} [${trimmed.length} chars total]. Pass --full to print entire concept.)`;
      const availExcerptBytes = maxBytes - Buffer.byteLength(prefix + suffix, 'utf8');
      if (availExcerptBytes >= 280) {
        const picked = [];
        let usedBytes = 0;
        const sep = '\n\n---\n\n';
        const sepBytes = Buffer.byteLength(sep, 'utf8');
        for (const item of matchingSections) {
          const secText = item.section.lines.join('\n').trim();
          const secBytes = Buffer.byteLength(secText, 'utf8');
          const needed = picked.length > 0 ? sepBytes + secBytes : secBytes;
          if (usedBytes + needed <= availExcerptBytes) {
            picked.push(secText);
            usedBytes += needed;
          } else {
            const remainingForSection = availExcerptBytes - usedBytes - (picked.length > 0 ? sepBytes : 0);
            const trimNote = '\n... [Section truncated; pass --full]';
            const minUseful = picked.length === 0 ? 120 : 500;
            const trimBudget = remainingForSection - Buffer.byteLength(trimNote, 'utf8');
            if (trimBudget >= minUseful) {
              picked.push(sliceToUtf8Bytes(secText, trimBudget) + trimNote);
              usedBytes = availExcerptBytes;
            }
            break;
          }
        }
        if (picked.length > 0) {
          return `${prefix}${picked.join(sep)}${suffix}`;
        }
      }
    }
  }

  const truncSuffix = `\n\n... [Truncated at ${maxBytes}B of ${trimmedBytes}B from ${concept.relativePath}. Pass --full or read ${concept.relativePath} directly for remaining sections]${toc ? `\nSection Outline:\n${toc}` : ''}`;
  const availHeadBytes = Math.max(160, maxBytes - Buffer.byteLength(truncSuffix, 'utf8'));
  return `${sliceToUtf8Bytes(trimmed, availHeadBytes)}${truncSuffix}`;
}

function buildConceptHeaderLines(c, includeFullMeta, collectSecondarySourceUris) {
  const headerLines = [
    `[Concept: ${c.frontmatter.title || c.relativePath}]`,
    `File:        ${c.relativePath}`,
    `Type:        ${c.frontmatter.type}`
  ];
  if (includeFullMeta) {
    if (c.frontmatter.description) headerLines.push(`Description: ${c.frontmatter.description}`);
    if (c.frontmatter.resource)    headerLines.push(`Resource:    ${c.frontmatter.resource}`);
    const secondaryUris = collectSecondarySourceUris(c.frontmatter);
    if (secondaryUris.length > 0) {
      const previewUris = secondaryUris.slice(0, 8);
      const moreSuffix = secondaryUris.length > 8 ? ` (+${secondaryUris.length - 8} more)` : '';
      headerLines.push(`Sources:     ${previewUris.join(', ')}${moreSuffix}`);
    }
    if (c.frontmatter.runtime)     headerLines.push(`Runtime:     ${c.frontmatter.runtime}`);
    if (c.frontmatter.computation) headerLines.push(`Computation: ${c.frontmatter.computation}`);
    if (c.frontmatter.tags)        headerLines.push(`Tags:        ${c.frontmatter.tags.join(', ')}`);
    if (c.frontmatter.status)      headerLines.push(`Status:      ${c.frontmatter.status}`);
    if (c.frontmatter.stale_after) headerLines.push(`Stale After: ${c.frontmatter.stale_after}`);

    let trustTier = 'unverified';
    if (c.frontmatter.verified) {
      const verifications = Array.isArray(c.frontmatter.verified) ? c.frontmatter.verified : [c.frontmatter.verified];
      const hasHuman = verifications.some(v => v && v.by && String(v.by).startsWith('human:'));
      trustTier = hasHuman ? 'human-reviewed' : 'machine-confirmed';
    }
    headerLines.push(`Trust Tier:  ${trustTier}`);
  }
  return headerLines;
}

function buildCompactNoticeLine(entry, idx, totalCount, withinCountBudget, isMultiSearchFull) {
  const c = entry.concept;
  if (!isMultiSearchFull && !withinCountBudget && entry.matchTier === 'search') {
    return `(Additional search match [${idx + 1} of ${totalCount}]. Query --file ${c.relativePath} --full or read ${c.relativePath} for full concept body.)`;
  }
  if (!isMultiSearchFull && !withinCountBudget) {
    return `(Matched via secondary sources: binding [${idx + 1} of ${totalCount}]. Read ${c.relativePath} or pass --full for full concept body.)`;
  }
  return `(Omitted full body to stay within cumulative context budget [${idx + 1} of ${totalCount}]. Query --file ${c.relativePath} --full or read ${c.relativePath} for full concept body.)`;
}

function estimateCompactEntryBytes(entry, idx, totalCount, isMultiSearchFull, collectSecondarySourceUris) {
  const c = entry.concept;
  const within =
    entry.matchTier === 'search'
      ? idx < MAX_SEARCH_FULL_CONCEPTS
      : (entry.matchTier === 'primary' || idx < MAX_FILE_FULL_CONCEPTS);
  const lines = [
    ...buildConceptHeaderLines(c, false, collectSecondarySourceUris),
    '----------------------------------------',
    buildCompactNoticeLine(entry, idx, totalCount, within, isMultiSearchFull),
    '\n========================================\n'
  ];
  return Buffer.byteLength(lines.join('\n') + '\n', 'utf8');
}

function formatQueryContextBlock({
  matchedEntries,
  missingQueriedFiles = [],
  forceFull = false,
  isSearchMode = false,
  maxOutputBytes = 9200,
  searchKeyword = null,
  rawSearchString = '',
  searchTokens = [],
  logSearch = null,
  collectSecondarySourceUris
}) {
  const isMultiSearchFull = forceFull && isSearchMode && matchedEntries.length > 1;
  let totalBodyCharsPrinted = 0;
  let outputBytes = 0;
  const outLines = [];

  const emit = (...parts) => {
    const line = parts.map(String).join(' ');
    outputBytes += Buffer.byteLength(line + '\n', 'utf8');
    outLines.push(line);
  };

  emit(`=== OKF CONTEXT BLOCK (${matchedEntries.length} concept(s) found) ===\n`);
  if (missingQueriedFiles.length > 0) {
    emit(`Note: Queried path(s) not found on disk: ${missingQueriedFiles.join(', ')} (matched via fallback/directory — check Resource/Sources below for exact file paths).\n`);
  }

  const displayedCount = forceFull ? matchedEntries.length : Math.min(matchedEntries.length, MAX_DISPLAYED_MATCHES);
  let omittedFooterText = '';
  if (matchedEntries.length > displayedCount) {
    const remainingEntries = matchedEntries.slice(displayedCount);
    const previewRemaining = remainingEntries.slice(0, 15).map(e => `  - ${e.concept.relativePath} (${e.concept.frontmatter.title || e.concept.frontmatter.type || 'Concept'})`);
    const extraTail = remainingEntries.length > 15 ? `\n  ... and ${remainingEntries.length - 15} more.` : '';
    omittedFooterText = `Additional matches omitted for context budget (${remainingEntries.length} more):\n${previewRemaining.join('\n')}${extraTail}\n\n========================================\n`;
  }

  const logSearchBytes = (logSearch && logSearch.found) ? Buffer.byteLength(logSearch.text + '\n', 'utf8') : 0;
  const omittedFooterBytes = (omittedFooterText ? Buffer.byteLength(omittedFooterText + '\n', 'utf8') : 0) + logSearchBytes;
  const compactEntryBytesList = [];
  for (let i = 0; i < displayedCount; i++) {
    compactEntryBytesList.push(
      estimateCompactEntryBytes(matchedEntries[i], i, matchedEntries.length, isMultiSearchFull, collectSecondarySourceUris)
    );
  }
  const dividerAndFooterBytes = Buffer.byteLength('----------------------------------------\n\n========================================\n\n', 'utf8');

  for (let idx = 0; idx < displayedCount; idx++) {
    const entry = matchedEntries[idx];
    const c = entry.concept;
    const withinCountBudget =
      entry.matchTier === 'search'
        ? idx < MAX_SEARCH_FULL_CONCEPTS
        : (entry.matchTier === 'primary' || idx < MAX_FILE_FULL_CONCEPTS);

    let trailingReservedBytes = omittedFooterBytes;
    for (let j = idx + 1; j < displayedCount; j++) {
      trailingReservedBytes += compactEntryBytesList[j];
    }
    const fullHeaderLines = buildConceptHeaderLines(c, true, collectSecondarySourceUris);
    const fullHeaderBytes = Buffer.byteLength(fullHeaderLines.join('\n') + '\n', 'utf8') + dividerAndFooterBytes;
    const remainingOutputBytes = maxOutputBytes - outputBytes - fullHeaderBytes - trailingReservedBytes;
    const remainingFullSearchBudget = MAX_FULL_SEARCH_BODY_CHARS - totalBodyCharsPrinted;

    const shouldPrintFull = isMultiSearchFull
      ? (idx === 0 || remainingFullSearchBudget >= 1500)
      : (forceFull || (withinCountBudget && (idx === 0 || remainingOutputBytes >= 750)));

    const headerLinesToPrint = shouldPrintFull
      ? fullHeaderLines
      : buildConceptHeaderLines(c, false, collectSecondarySourceUris);
    for (const hLine of headerLinesToPrint) {
      emit(hLine);
    }

    emit(`----------------------------------------`);
    if (shouldPrintFull) {
      let perConceptBudget;
      if (isMultiSearchFull) {
        perConceptBudget = idx === 0 ? MAX_FULL_SEARCH_BODY_CHARS : Math.max(1500, remainingFullSearchBudget);
      } else if (forceFull) {
        perConceptBudget = MAX_CONCEPT_CHARS;
      } else if (displayedCount === 1) {
        perConceptBudget = Math.max(1200, remainingOutputBytes);
      } else if (idx === 0) {
        const nextEntry = matchedEntries[1];
        const nextWithin =
          nextEntry.matchTier === 'search'
            ? 1 < MAX_SEARCH_FULL_CONCEPTS
            : (nextEntry.matchTier === 'primary' || 1 < MAX_FILE_FULL_CONCEPTS);
        if (nextWithin && remainingOutputBytes > 2400) {
          const nextBodyBytes = Buffer.byteLength(nextEntry.concept.body.trim(), 'utf8');
          const reserveForNext = Math.min(nextBodyBytes + 400, Math.floor(remainingOutputBytes * 0.42));
          perConceptBudget = Math.max(1600, remainingOutputBytes - reserveForNext);
        } else {
          perConceptBudget = Math.max(1200, remainingOutputBytes);
        }
      } else {
        perConceptBudget = Math.max(700, remainingOutputBytes);
      }
      const renderedBody = formatConceptBody(c, perConceptBudget, {
        forceFull,
        isMultiSearchFull,
        searchKeyword,
        rawSearchString,
        searchTokens
      });
      totalBodyCharsPrinted += renderedBody.length;
      emit(renderedBody);
    } else {
      emit(buildCompactNoticeLine(entry, idx, matchedEntries.length, withinCountBudget, isMultiSearchFull));
    }
    emit(`\n========================================\n`);
  }
  if (omittedFooterText) {
    emit(omittedFooterText);
  }
  if (logSearch && logSearch.found) {
    emit(logSearch.text);
  }

  return {
    text: outLines.join('\n'),
    outputBytes
  };
}

module.exports = {
  sliceToUtf8Bytes,
  buildBoundedToc,
  formatConceptBody,
  formatQueryContextBlock
};
