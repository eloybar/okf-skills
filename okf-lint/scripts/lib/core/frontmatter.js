'use strict';

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;

  const yamlText = match[1];
  const result = {};
  const lines = yamlText.split(/\r?\n/);

  function stripInlineComment(str) {
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '"' && !inSingle && (i === 0 || str[i - 1] !== '\\')) {
        inDouble = !inDouble;
      } else if (ch === "'" && !inDouble) {
        if (inSingle && str[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = !inSingle;
      } else if (ch === '#' && !inDouble && !inSingle) {
        if (i === 0 || /\s/.test(str[i - 1])) {
          return str.slice(0, i).trimEnd();
        }
      }
    }
    return str.trimEnd();
  }

  function unquote(s) {
    s = stripInlineComment(s.trim()).trim();
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
      return s.slice(1, -1).replace(/\\(["\\nt])/g, (_, ch) => {
        if (ch === 'n') return '\n';
        if (ch === 't') return '\t';
        return ch;
      });
    }
    if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
    return s;
  }

  function splitByTopLevelComma(str) {
    const parts = [];
    let current = '';
    let inQuotes = false;
    let quoteChar = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if ((ch === '"' || ch === "'") && (i === 0 || str[i - 1] !== '\\')) {
        if (!inQuotes) {
          inQuotes = true;
          quoteChar = ch;
        } else if (ch === quoteChar) {
          inQuotes = false;
        }
      }
      if (ch === ',' && !inQuotes) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
  }

  function parseInlineObject(str) {
    const inner = str.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const part of splitByTopLevelComma(inner)) {
      const cIdx = part.indexOf(':');
      if (cIdx !== -1) {
        const k = part.slice(0, cIdx).trim();
        const v = unquote(part.slice(cIdx + 1));
        obj[k] = v;
      }
    }
    return obj;
  }

  function parseBlockScalar(header, parentIndent, startLineIdx) {
    const style = header[0]; // '|' or '>'
    const chomp = header[1] === '-' ? 'strip' : (header[1] === '+' ? 'keep' : 'clip');
    const collected = [];
    let blockIndent = null;
    let j = startLineIdx + 1;

    for (; j < lines.length; j++) {
      const raw = lines[j];
      if (raw.trim() === '') {
        collected.push('');
        continue;
      }
      const lineIndent = raw.search(/\S/);
      if (lineIndent <= parentIndent) {
        break;
      }
      if (blockIndent === null) {
        blockIndent = lineIndent;
      }
      collected.push(raw.slice(Math.min(blockIndent, lineIndent)));
    }

    let trailingBlanks = 0;
    while (collected.length > 0 && collected[collected.length - 1] === '') {
      collected.pop();
      trailingBlanks++;
    }

    let text = '';
    if (style === '|') {
      text = collected.join('\n');
    } else {
      // Folded scalar (>): join consecutive non-empty unindented lines with spaces; preserve blank lines & indented lines
      let out = '';
      let prevNonEmptyUnindented = false;
      for (let idx = 0; idx < collected.length; idx++) {
        const ln = collected[idx];
        if (ln === '') {
          out += '\n';
          prevNonEmptyUnindented = false;
        } else {
          const isMoreIndented = /^\s/.test(ln);
          if (idx > 0) {
            if (prevNonEmptyUnindented && !isMoreIndented) {
              out += ' ';
            } else if (!out.endsWith('\n')) {
              out += '\n';
            }
          }
          out += ln;
          prevNonEmptyUnindented = !isMoreIndented;
        }
      }
      text = out;
    }

    if (chomp === 'clip' && (collected.length > 0 || trailingBlanks > 0)) {
      text += '\n';
    } else if (chomp === 'keep') {
      text += '\n'.repeat(1 + trailingBlanks);
    }

    return { value: text, nextIndex: j - 1 };
  }

  let currentKey = null;
  let currentList = null;
  let currentMap = null;
  let currentListObj = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.search(/\S/);

    // Top-level key
    if (indent === 0) {
      currentList = null;
      currentMap = null;
      currentListObj = null;

      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;

      const key = trimmed.slice(0, colonIdx).trim();
      const rawVal = stripInlineComment(trimmed.slice(colonIdx + 1).trim()).trim();
      currentKey = key;

      if (!rawVal) {
        result[key] = null;
      } else if (/^[|>][+-]?$/.test(rawVal)) {
        const block = parseBlockScalar(rawVal, indent, i);
        result[key] = block.value;
        i = block.nextIndex;
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1).trim();
        result[key] = inner ? splitByTopLevelComma(inner).map(unquote).filter(Boolean) : [];
      } else if (rawVal.startsWith('{') && rawVal.endsWith('}')) {
        result[key] = parseInlineObject(rawVal);
      } else {
        result[key] = unquote(rawVal);
      }
    } else if (currentKey) {
      // Indented under currentKey
      if (trimmed.startsWith('-')) {
        if (!Array.isArray(result[currentKey])) {
          result[currentKey] = [];
        }
        currentList = result[currentKey];
        currentMap = null;

        const afterDash = stripInlineComment(trimmed.slice(1).trim()).trim();
        if (!afterDash) {
          currentListObj = {};
          currentList.push(currentListObj);
        } else if (afterDash.startsWith('{') && afterDash.endsWith('}')) {
          currentListObj = null;
          currentList.push(parseInlineObject(afterDash));
        } else {
          const colonIdx = afterDash.indexOf(':');
          const looksLikeKeyVal = colonIdx !== -1 && !afterDash.startsWith('"') && !afterDash.startsWith("'") && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(afterDash);
          if (looksLikeKeyVal) {
            currentListObj = {};
            const k = afterDash.slice(0, colonIdx).trim();
            const vRaw = afterDash.slice(colonIdx + 1).trim();
            if (/^[|>][+-]?$/.test(vRaw)) {
              const block = parseBlockScalar(vRaw, indent + 2, i);
              currentListObj[k] = block.value;
              i = block.nextIndex;
            } else {
              currentListObj[k] = unquote(vRaw);
            }
            currentList.push(currentListObj);
          } else {
            currentListObj = null;
            currentList.push(unquote(afterDash));
          }
        }
      } else {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx !== -1) {
          const k = trimmed.slice(0, colonIdx).trim();
          const vRaw = stripInlineComment(trimmed.slice(colonIdx + 1).trim()).trim();

          let parsedVal;
          if (/^[|>][+-]?$/.test(vRaw)) {
            const block = parseBlockScalar(vRaw, indent, i);
            parsedVal = block.value;
            i = block.nextIndex;
          } else if (vRaw.startsWith('[') && vRaw.endsWith(']')) {
            const inner = vRaw.slice(1, -1).trim();
            parsedVal = inner ? splitByTopLevelComma(inner).map(unquote).filter(Boolean) : [];
          } else if (vRaw.startsWith('{') && vRaw.endsWith('}')) {
            parsedVal = parseInlineObject(vRaw);
          } else {
            parsedVal = unquote(vRaw);
          }

          if (currentListObj) {
            currentListObj[k] = parsedVal;
          } else {
            if (!result[currentKey] || typeof result[currentKey] !== 'object' || Array.isArray(result[currentKey])) {
              result[currentKey] = {};
            }
            currentMap = result[currentKey];
            currentMap[k] = parsedVal;
          }
        }
      }
    }
  }

  return result;
}

function getConceptBody(content) {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return content;
  return content.slice(match[0].length).trim();
}

function serializeFrontmatter(fm) {
  let out = '---\n';

  function formatScalar(val) {
    if (val === undefined || val === null) return '';
    const str = String(val);
    if (str.includes(':') || str.includes('#') || str.includes('[') || str.includes(']') || str.includes('{') || str.includes('}') || str.includes(',')) {
      if (str.startsWith('http://') || str.startsWith('https://') || str.startsWith('file://') || str.startsWith('bigquery://')) {
        if (!str.includes(',') && !str.includes('#') && !str.includes(' ')) return str;
      }
      return `"${str.replace(/"/g, '\\"')}"`;
    }
    return str;
  }

  const orderedKeys = [
    'okf_version', 'type', 'title', 'description', 'resource', 'tags',
    'status', 'stale_after', 'archived_at', 'generated', 'verified',
    'sources', 'usage_window', 'runtime', 'parameters', 'computation', 'executor', 'attester'
  ];

  const allKeys = Array.from(new Set([...orderedKeys, ...Object.keys(fm)]));

  for (const key of allKeys) {
    if (!(key in fm) || fm[key] === undefined || fm[key] === null) continue;
    const val = fm[key];

    if (key === 'tags' && Array.isArray(val)) {
      out += `tags: [${val.map(formatScalar).join(', ')}]\n`;
    } else if (Array.isArray(val)) {
      if (val.length === 0) continue;
      out += `${key}:\n`;
      for (const item of val) {
        if (typeof item === 'object' && item !== null) {
          const entries = Object.entries(item).filter(([, v]) => v !== undefined && v !== null);
          if (entries.length === 0) continue;
          const [firstK, firstV] = entries[0];
          const firstFormatted = Array.isArray(firstV)
            ? `[${firstV.map(formatScalar).join(', ')}]`
            : formatScalar(firstV);
          out += `  - ${firstK}: ${firstFormatted}\n`;
          for (let idx = 1; idx < entries.length; idx++) {
            const [k, v] = entries[idx];
            if (Array.isArray(v)) {
              out += `    ${k}: [${v.map(formatScalar).join(', ')}]\n`;
            } else {
              out += `    ${k}: ${formatScalar(v)}\n`;
            }
          }
        } else {
          out += `  - ${formatScalar(item)}\n`;
        }
      }
    } else if (typeof val === 'object') {
      out += `${key}:\n`;
      for (const [k, v] of Object.entries(val)) {
        if (v === undefined || v === null) continue;
        if (Array.isArray(v)) {
          out += `  ${k}: [${v.map(formatScalar).join(', ')}]\n`;
        } else {
          out += `  ${k}: ${formatScalar(v)}\n`;
        }
      }
    } else {
      out += `${key}: ${formatScalar(val)}\n`;
    }
  }

  out += '---';
  return out;
}

function normalizeActor(actorStr) {
  if (!actorStr || typeof actorStr !== 'string') return actorStr;
  const trimmed = actorStr.trim();
  if (trimmed.startsWith('agent:')) {
    return trimmed.slice('agent:'.length);
  }
  return trimmed;
}

function computeTrustTier(fm) {
  if (!fm || !fm.verified) return 'unverified';
  const verifications = Array.isArray(fm.verified) ? fm.verified : [fm.verified];
  if (verifications.length === 0) return 'unverified';
  const hasValidVerifier = verifications.some(v => v && v.by);
  if (!hasValidVerifier) return 'unverified';
  const hasHuman = verifications.some(v => v && v.by && String(v.by).startsWith('human:'));
  return hasHuman ? 'human-reviewed' : 'machine-confirmed';
}

module.exports = {
  parseFrontmatter,
  serializeFrontmatter,
  getConceptBody,
  normalizeActor,
  computeTrustTier
};
