const SEARCH_STOPWORDS = new Set(['a', 'an', 'the', 'to', 'in', 'on', 'of', 'or', 'and', 'for', 'by', 'is', 'at', 'with', 'from']);
const GENERIC_SUBTOKEN_STOPWORDS = new Set([
  'api', 'src', 'lib', 'app', 'pkg', 'bin', 'cmd', 'cli', 'get', 'set', 'use', 'has', 'can',
  'new', 'old', 'all', 'one', 'two', 'ids', 'idx', 'val', 'res', 'req', 'err', 'msg', 'str',
  'num', 'obj', 'arr', 'cfg', 'opt', 'btn', 'handler'
]);
const GENERIC_HEADER_RESCUE_STOPWORDS = new Set([
  'concept', 'concepts', 'skill', 'skills', 'playbook', 'playbooks', 'subsystem', 'subsystems',
  'decision', 'decisions', 'utility', 'system', 'service', 'services', 'module', 'specification',
  'architecture', 'guide', 'overview', 'config', 'configuration'
]);

const { collectConceptResourceUris: defaultCollectConceptResourceUris } = require('./okf-core.js');

function extractCasePreservedTerms(rawQuery) {
  if (!rawQuery || typeof rawQuery !== 'string') return [];
  const rawTerms = rawQuery
    // Agents often mirror --file syntax and pass comma/semicolon-separated keywords.
    .split(/[\s,;]+/)
    .map(t => t.replace(/^[^a-zA-Z0-9_./-]+|[^a-zA-Z0-9_./-]+$/g, ''))
    .filter(Boolean);
  const meaningful = rawTerms.filter(t => t.length > 2 || !SEARCH_STOPWORDS.has(t.toLowerCase()));
  return meaningful.length > 0 ? meaningful : rawTerms;
}

function tokenizeSearchQuery(rawQuery) {
  return extractCasePreservedTerms(rawQuery).map(t => t.toLowerCase());
}

function expandCompoundSubTokens(rawTerm) {
  if (!rawTerm || typeof rawTerm !== 'string') return [];
  const tokLower = rawTerm.toLowerCase();
  const splitCamel = rawTerm
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const parts = splitCamel
    .split(/[\s/\\._:-]+/)
    .map(p => p.toLowerCase().trim())
    .filter(p => p.length >= 3 && p !== tokLower && !SEARCH_STOPWORDS.has(p) && !GENERIC_SUBTOKEN_STOPWORDS.has(p));
  return Array.from(new Set(parts));
}

function stemToken(rawWord) {
  if (!rawWord || typeof rawWord !== 'string') return '';
  let w = rawWord.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (w.length < 4 || /^\d+$/.test(w)) return w;

  // Ordered conservative English morphological suffix rules (Porter-lite)
  const rules = [
    [/ization$/, 'iz'],
    [/isation$/, 'is'],
    [/ational$/, ''],
    [/fulness$/, ''],
    [/ousness$/, ''],
    [/iveness$/, ''],
    [/ations$/, ''],
    [/ation$/, ''],
    [/ating$/, ''],
    [/ated$/, ''],
    [/ments$/, ''],
    [/ment$/, ''],
    [/tions$/, 't'],
    [/tion$/, 't'],
    [/sions$/, 's'],
    [/sion$/, 's'],
    [/ings$/, ''],
    [/ing$/, ''],
    [/ies$/, 'y'],
    [/ied$/, 'y'],
    [/ers$/, ''],
    [/er$/, ''],
    [/ed$/, ''],
    [/ly$/, ''],
    [/ate$/, ''],
    [/es$/, ''],
    [/s$/, '']
  ];

  for (const [re, rep] of rules) {
    if (re.test(w)) {
      // Avoid stripping trailing 's' from words ending in 'ss', 'us', or 'is'
      if (re.source === 's$' && /(?:ss|us|is)$/.test(w)) continue;
      const next = w.replace(re, rep);
      if (next.length >= 3) {
        w = next;
        break;
      }
    }
  }
  // Collapse doubled trailing consonant produced by -ing/-ed (e.g., running -> run, throttled -> throttl)
  if (w.length >= 4 && /([bcdfghjklmnpqrstvwxz])\1$/.test(w) && !/(?:ss|ll)$/.test(w)) {
    w = w.slice(0, -1);
  }
  // Strip silent trailing 'e' on 4+ char roots so cache/caching/cached and throttle/throttling align
  if (w.length >= 4 && w.endsWith('e') && !/(?:ee|ie|oe|ye)$/.test(w)) {
    w = w.slice(0, -1);
  }
  return w;
}

function extractStemCounts(text) {
  const counts = new Map();
  let total = 0;
  if (!text || typeof text !== 'string') return { counts, total };
  const words = text.toLowerCase().match(/[a-z0-9]{2,}/g);
  if (!words) return { counts, total };
  for (const raw of words) {
    if (SEARCH_STOPWORDS.has(raw)) continue;
    const st = stemToken(raw);
    if (!st || st.length < 3) continue;
    counts.set(st, (counts.get(st) || 0) + 1);
    total++;
  }
  return { counts, total };
}

function compileWordBoundaryRegex(term) {
  if (!term || /[./\\:_-]/.test(term)) return null;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`);
}

function hasWordBoundaryMatch(blob, term, compiledRegex) {
  if (!blob || !term) return false;
  if (compiledRegex === undefined) {
    compiledRegex = compileWordBoundaryRegex(term);
  }
  return compiledRegex ? compiledRegex.test(blob) : blob.includes(term);
}

function normalizeAliases(rawAliases) {
  if (!rawAliases) return [];
  if (Array.isArray(rawAliases)) {
    return rawAliases.map(a => String(a || '').trim().toLowerCase()).filter(Boolean);
  }
  if (typeof rawAliases === 'string') {
    return rawAliases.split(',').map(a => a.trim().toLowerCase()).filter(Boolean);
  }
  return [];
}

function rankSearchMatches(allConcepts, rawSearchString, collectConceptResourceUris = defaultCollectConceptResourceUris) {
  if (!rawSearchString || typeof rawSearchString !== 'string' || !Array.isArray(allConcepts) || allConcepts.length === 0) {
    return [];
  }
  const searchKeyword = rawSearchString.toLowerCase().trim();
  if (!searchKeyword) return [];

  const caseTerms = extractCasePreservedTerms(rawSearchString);
  const termGroups = caseTerms.map(rawTerm => {
    const tok = rawTerm.toLowerCase();
    const strippedSlash = tok.replace(/^\/+|\/+$/g, '');
    const alt = strippedSlash && strippedSlash !== tok ? strippedSlash : null;
    const stem = stemToken(strippedSlash || tok);
    return {
      rawTerm,
      tok,
      tokRegex: compileWordBoundaryRegex(tok),
      stem,
      strippedSlash: alt,
      altRegex: alt ? compileWordBoundaryRegex(alt) : null,
      subTokens: expandCompoundSubTokens(rawTerm)
    };
  });
  const searchTokens = termGroups.map(g => g.tok);
  const queryStems = Array.from(new Set(termGroups.map(g => g.stem).filter(s => s && s.length >= 3)));
  const hasAnySubTokens = termGroups.some(g => g.subTokens.length > 0);

  const exactAndFullMatches = [];
  const partialMatches = [];
  const preparedConcepts = [];
  const stemDf = new Map();
  let totalDocLen = 0;

  for (const c of allConcepts) {
    const fm = c.frontmatter || {};
    const title = (fm.title || '').toLowerCase();
    const desc = (fm.description || '').toLowerCase();
    const type = (fm.type || '').toLowerCase();
    const runtime = (fm.runtime || '').toLowerCase();
    const tags = (fm.tags || []).map(t => String(t).toLowerCase());
    const aliases = normalizeAliases(fm.aliases);
    const relPath = (c.relativePath || c.file || '').toLowerCase();
    const body = (c.body || '').toLowerCase();
    let sourcesText = '';
    for (const uri of collectConceptResourceUris(fm)) {
      sourcesText += ' ' + String(uri).toLowerCase();
    }
    if (Array.isArray(fm.sources)) {
      for (const src of fm.sources) {
        if (src && typeof src === 'object') {
          if (src.title) sourcesText += ' ' + String(src.title).toLowerCase();
          if (src.description) sourcesText += ' ' + String(src.description).toLowerCase();
          if (src.author) sourcesText += ' ' + String(src.author).toLowerCase();
          if (src.id) sourcesText += ' ' + String(src.id).toLowerCase();
        }
      }
    }

    const rescueHeaderBlob = [title, aliases.join(' '), tags.join(' '), relPath, sourcesText, desc].join(' ');
    const headerBlob = [title, aliases.join(' '), desc, type, runtime, tags.join(' '), relPath, sourcesText].join(' ');
    const fullBlob = headerBlob + '\n' + body;

    const headerStems = extractStemCounts(headerBlob);
    const bodyStems = extractStemCounts(body);
    const docStemCounts = new Map(bodyStems.counts);
    for (const [st, cnt] of headerStems.counts.entries()) {
      docStemCounts.set(st, (docStemCounts.get(st) || 0) + cnt * 3);
    }
    const docLen = Math.max(1, bodyStems.total + headerStems.total * 3);
    totalDocLen += docLen;
    for (const st of queryStems) {
      if (docStemCounts.has(st)) {
        stemDf.set(st, (stemDf.get(st) || 0) + 1);
      }
    }

    const isHeaderExactPhrase =
      title.includes(searchKeyword) ||
      aliases.some(a => a.includes(searchKeyword)) ||
      desc.includes(searchKeyword) ||
      type.includes(searchKeyword) ||
      runtime.includes(searchKeyword) ||
      tags.some(t => t.includes(searchKeyword)) ||
      sourcesText.includes(searchKeyword);
    const isExactPhrase = isHeaderExactPhrase || body.includes(searchKeyword);

    let tokenHitCount = 0;
    let headerTokenHits = 0;
    let weightedScore = (isExactPhrase ? 100 : 0) + (isHeaderExactPhrase ? 50 : 0);
    for (const group of termGroups) {
      const tok = group.tok;
      const tokRe = group.tokRegex;
      const alt = group.strippedSlash;
      const altRe = group.altRegex;
      const matchedFull = hasWordBoundaryMatch(fullBlob, tok, tokRe) || (alt && hasWordBoundaryMatch(fullBlob, alt, altRe));
      if (matchedFull) {
        tokenHitCount++;
        let inHeader = false;
        if (hasWordBoundaryMatch(title, tok, tokRe) || (alt && hasWordBoundaryMatch(title, alt, altRe))) {
          weightedScore += 10;
          inHeader = true;
        }
        if (aliases.some(a => hasWordBoundaryMatch(a, tok, tokRe) || (alt && hasWordBoundaryMatch(a, alt, altRe)))) {
          weightedScore += 10;
          inHeader = true;
        }
        if (tags.some(t => hasWordBoundaryMatch(t, tok, tokRe) || (alt && hasWordBoundaryMatch(t, alt, altRe))) || hasWordBoundaryMatch(relPath, tok, tokRe) || (alt && hasWordBoundaryMatch(relPath, alt, altRe))) {
          weightedScore += 8;
          inHeader = true;
        }
        if (hasWordBoundaryMatch(desc, tok, tokRe) || (alt && hasWordBoundaryMatch(desc, alt, altRe))) {
          weightedScore += 6;
          inHeader = true;
        }
        if (hasWordBoundaryMatch(sourcesText, tok, tokRe) || (alt && hasWordBoundaryMatch(sourcesText, alt, altRe))) {
          weightedScore += 4;
          inHeader = true;
        }
        if (inHeader) {
          headerTokenHits++;
        } else {
          weightedScore += 1;
        }
      }
    }
    weightedScore += headerTokenHits * 5;

    preparedConcepts.push({
      concept: c,
      title,
      aliases,
      desc,
      tags,
      relPath,
      sourcesText,
      rescueHeaderBlob,
      headerBlob,
      fullBlob,
      docStemCounts,
      headerStemCounts: headerStems.counts,
      docLen,
      isExactPhrase,
      tokenHitCount,
      headerTokenHits,
      weightedScore,
      bm25Score: 0,
      stemHitCount: 0
    });
  }

  // Compute Okapi BM25 scores (k1 = 1.5, b = 0.75) across the corpus for IDF-weighted tie-breaking & morphological rescue
  const docCount = preparedConcepts.length;
  const avgDocLen = docCount > 0 ? Math.max(1, totalDocLen / docCount) : 1;
  const k1 = 1.5;
  const b = 0.75;

  for (const item of preparedConcepts) {
    let bm25 = 0;
    let stemHits = 0;
    let headerStemHits = 0;
    for (const st of queryStems) {
      const tf = item.docStemCounts.get(st) || 0;
      if (tf <= 0) continue;
      stemHits++;
      if (item.headerStemCounts.has(st)) headerStemHits++;
      const df = stemDf.get(st) || 1;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (item.docLen / avgDocLen))));
    }
    item.bm25Score = bm25;
    item.stemHitCount = stemHits;
    item.weightedScore += Math.round((bm25 * 8 + headerStemHits * 5) * 100) / 100;
    if (String((item.concept.frontmatter && item.concept.frontmatter.status) || '').toLowerCase() === 'deprecated') {
      item.weightedScore = Math.round(item.weightedScore * 0.6 * 100) / 100;
    }

    if (item.isExactPhrase || (searchTokens.length > 1 && item.tokenHitCount === searchTokens.length)) {
      exactAndFullMatches.push({
        concept: item.concept,
        tokenHitCount: item.tokenHitCount,
        headerTokenHits: item.headerTokenHits,
        isExactPhrase: item.isExactPhrase,
        weightedScore: item.weightedScore
      });
    } else if (
      searchTokens.length >= 2 &&
      (item.tokenHitCount >= Math.max(2, Math.ceil(searchTokens.length * 0.5)) ||
        (item.tokenHitCount >= 2 && item.headerTokenHits >= 1) ||
        (queryStems.length >= 2 && item.stemHitCount >= Math.max(2, Math.ceil(queryStems.length * 0.5))))
    ) {
      partialMatches.push({
        concept: item.concept,
        tokenHitCount: item.tokenHitCount,
        headerTokenHits: item.headerTokenHits,
        weightedScore: item.weightedScore
      });
    }
  }

  const hasPureBodyScatterExact =
    exactAndFullMatches.length > 0 &&
    partialMatches.length > 0 &&
    exactAndFullMatches.every(m => !m.isExactPhrase && m.headerTokenHits === 0);
  const strongHeaderPartials = hasPureBodyScatterExact
    ? partialMatches.filter(m => m.headerTokenHits >= 2)
    : [];
  const usedPartial =
    (exactAndFullMatches.length === 0 && partialMatches.length > 0) ||
    strongHeaderPartials.length > 0;
  let chosen = strongHeaderPartials.length > 0
    ? exactAndFullMatches.concat(strongHeaderPartials)
    : (exactAndFullMatches.length > 0 ? exactAndFullMatches : partialMatches);

  // Stemmed BM25 rescue when raw substring matching finds 0 matches (e.g. "caching throttling" -> "cache" & "throttle")
  if (chosen.length === 0 && queryStems.length > 0) {
    const minStemHits = queryStems.length === 1 ? 1 : Math.max(2, Math.ceil(queryStems.length * 0.5));
    const stemmedRescue = [];
    for (const item of preparedConcepts) {
      if (item.stemHitCount >= minStemHits && item.bm25Score > 0) {
        let headerStemHits = 0;
        for (const st of queryStems) {
          if (item.headerStemCounts.has(st)) headerStemHits++;
        }
        stemmedRescue.push({
          concept: item.concept,
          tokenHitCount: item.stemHitCount,
          weightedScore: Math.round((item.bm25Score * 10 + headerStemHits * 6) * 100) / 100
        });
      }
    }
    if (stemmedRescue.length > 0) {
      chosen = stemmedRescue;
    }
  }

  // Fallback rescues when multi-keyword queries have 0 raw-token matches (e.g. camelCase identifiers or /api/... routes)
  if (chosen.length === 0 && termGroups.length >= 2) {
    if (hasAnySubTokens) {
      const compoundRescue = [];
      const minCovered = Math.max(2, Math.ceil(termGroups.length * 0.5));
      for (const item of preparedConcepts) {
        let coveredTerms = 0;
        let compoundHeaderHits = 0;
        let subScore = item.weightedScore;
        for (const group of termGroups) {
          const fullMatched =
            item.fullBlob.includes(group.tok) ||
            (group.strippedSlash && item.fullBlob.includes(group.strippedSlash));
          if (fullMatched) {
            coveredTerms++;
            if (
              item.headerBlob.includes(group.tok) ||
              (group.strippedSlash && item.headerBlob.includes(group.strippedSlash))
            ) {
              compoundHeaderHits++;
            }
            continue;
          }
          if (group.subTokens.length > 0) {
            let anySubHit = false;
            let anySubHeader = false;
            for (const st of group.subTokens) {
              if (item.fullBlob.includes(st)) {
                anySubHit = true;
                if (item.headerBlob.includes(st)) {
                  anySubHeader = true;
                  subScore += 3;
                } else {
                  subScore += 1;
                }
              }
            }
            if (anySubHit) {
              coveredTerms++;
              if (anySubHeader) compoundHeaderHits++;
            }
          }
        }
        if (coveredTerms >= minCovered && (item.tokenHitCount >= 1 || compoundHeaderHits >= 2)) {
          compoundRescue.push({
            concept: item.concept,
            tokenHitCount: coveredTerms * 10 + item.tokenHitCount,
            weightedScore: subScore
          });
        }
      }
      if (compoundRescue.length > 0) {
        chosen = compoundRescue;
      }
    }

    if (chosen.length === 0) {
      // Selective structural-header and hyphenated-bigram rescue against title/aliases/tags/relPath/sources/description
      const maxAllowedDf = Math.max(3, Math.ceil(allConcepts.length * 0.25));
      const selectiveTokens = [];
      for (const group of termGroups) {
        const tok = group.tok;
        if (tok.length < 4 || GENERIC_HEADER_RESCUE_STOPWORDS.has(tok) || SEARCH_STOPWORDS.has(tok)) continue;
        let df = 0;
        for (const item of preparedConcepts) {
          if (item.rescueHeaderBlob.includes(tok) || (group.strippedSlash && item.rescueHeaderBlob.includes(group.strippedSlash))) {
            df++;
          }
        }
        if (df > 0 && df <= maxAllowedDf && (allConcepts.length < 2 || df < allConcepts.length)) {
          selectiveTokens.push(group);
        }
      }
      for (let i = 0; i < termGroups.length - 1; i++) {
        const a = termGroups[i].tok;
        const b = termGroups[i + 1].tok;
        if (a.length >= 3 && b.length >= 3 && !SEARCH_STOPWORDS.has(a) && !SEARCH_STOPWORDS.has(b)) {
          const bigram = `${a}-${b}`;
          let df = 0;
          for (const item of preparedConcepts) {
            if (item.rescueHeaderBlob.includes(bigram)) df++;
          }
          if (df > 0 && df <= maxAllowedDf && (allConcepts.length < 2 || df < allConcepts.length)) {
            selectiveTokens.push({ tok: bigram, strippedSlash: null });
          }
        }
      }
      if (selectiveTokens.length > 0) {
        const headerRescue = [];
        for (const item of preparedConcepts) {
          let rescueHits = 0;
          for (const group of selectiveTokens) {
            if (item.rescueHeaderBlob.includes(group.tok) || (group.strippedSlash && item.rescueHeaderBlob.includes(group.strippedSlash))) {
              rescueHits++;
            }
          }
          if (rescueHits > 0) {
            headerRescue.push({
              concept: item.concept,
              tokenHitCount: rescueHits,
              weightedScore: item.weightedScore
            });
          }
        }
        chosen = headerRescue;
      }
    }
  }

  if (usedPartial) {
    chosen.sort((a, b) => (b.weightedScore - a.weightedScore) || (b.tokenHitCount - a.tokenHitCount));
  } else {
    chosen.sort((a, b) => (b.tokenHitCount - a.tokenHitCount) || (b.weightedScore - a.weightedScore));
  }
  return chosen;
}

module.exports = {
  SEARCH_STOPWORDS,
  GENERIC_SUBTOKEN_STOPWORDS,
  GENERIC_HEADER_RESCUE_STOPWORDS,
  extractCasePreservedTerms,
  tokenizeSearchQuery,
  expandCompoundSubTokens,
  stemToken,
  extractStemCounts,
  normalizeAliases,
  rankSearchMatches
};
