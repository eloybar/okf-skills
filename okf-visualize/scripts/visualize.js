const fs = require('fs');
const path = require('path');

function parseArgs() {
  const args = {};
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--bundle' && process.argv[i + 1]) {
      args.bundle = path.resolve(process.argv[i + 1]);
      i++;
    } else if (process.argv[i] === '--out' && process.argv[i + 1]) {
      args.out = path.resolve(process.argv[i + 1]);
      i++;
    } else if (process.argv[i] === '--no-open') {
      args.noOpen = true;
    }
  }
  return args;
}

// === BEGIN OKF SHARED FRONTMATTER CORE (AUTO-SYNCED FROM scripts/lib/okf-core.js) ===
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
// === END OKF SHARED FRONTMATTER CORE ===

function parseFrontmatterWithBody(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { frontmatter: {}, body: content };
  }
  return {
    frontmatter: parseFrontmatter(content) || {},
    body: content.slice(match[0].length).trim()
  };
}

function extractLinks(body, docDir, bundleRoot) {
  // Strip fenced code blocks and inline backticked code
  const stripped = body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]+`/g, '');

  const linkRe = /\]\(([^)\s]+\.md)(?:#[A-Za-z0-9_\-]*)?\)/g;
  const out = [];
  const seen = new Set();
  const bundleRootResolved = path.resolve(bundleRoot);

  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    const target = match[1];
    if (target.includes('://')) {
      continue;
    }
    try {
      let resolvedPath;
      if (target.startsWith('/')) {
        resolvedPath = path.join(bundleRootResolved, target);
      } else {
        resolvedPath = path.resolve(docDir, target);
      }
      const relative = path.relative(bundleRootResolved, resolvedPath);
      let rel = relative.split(path.sep).join('/');
      if (rel.endsWith('.md')) {
        rel = rel.slice(0, -3);
      }
      if (rel && !seen.has(rel)) {
        seen.add(rel);
        out.push(rel);
      }
    } catch (e) {
      // Ignore resolving errors
    }
  }
  return out;
}

function walkConcepts(dir, bundleRoot, list = []) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      walkConcepts(fullPath, bundleRoot, list);
    } else if (stat.isFile() && file.endsWith('.md')) {
      const lowerFile = file.toLowerCase();
      if (lowerFile === 'index.md' || lowerFile === 'log.md') {
        continue;
      }
      list.push(fullPath);
    }
  }
  return list;
}

function buildGraph(concepts) {
  const ids = new Set(concepts.map(c => c.id));
  const TYPE_PALETTE = {
    "BigQuery Dataset": "#8b5cf6",
    "BigQuery Table": "#3b82f6",
    "Reference": "#10b981",
    "Attested Computation": "#f59e0b",
    "Concept": "#0ea5e9",
    "Skill": "#6366f1",
    "Playbook": "#ec4899",
    "Utility": "#14b8a6",
    "Decision": "#f97316",
    "Metric": "#eab308",
    "Subsystem": "#2563eb"
  };
  const DEFAULT_NODE_COLOR = "#94a3b8";

  const nodes = concepts.map(c => {
    const color = TYPE_PALETTE[c.type] || DEFAULT_NODE_COLOR;
    const size = 30 + Math.min(60, Math.floor(c.body.length / 200));
    return {
      data: {
        id: c.id,
        label: c.title || c.id,
        type: c.type,
        description: c.description,
        resource: c.resource,
        tags: c.tags,
        color: color,
        size: size,
        status: c.status,
        stale_after: c.stale_after,
        verified: c.verified,
        generated: c.generated,
        sources: c.sources,
        usage_window: c.usage_window,
        runtime: c.runtime,
        parameters: c.parameters,
        computation: c.computation,
        executor: c.executor,
        attester: c.attester
      }
    };
  });

  const edges = [];
  const seenEdges = new Set();

  for (const c of concepts) {
    for (const target of c.links_to) {
      if (target === c.id || !ids.has(target)) {
        continue;
      }
      const key = `${c.id}__${target}`;
      if (seenEdges.has(key)) {
        continue;
      }
      seenEdges.add(key);
      edges.push({
        data: {
          id: `${c.id}__${target}`,
          source: c.id,
          target: target
        }
      });
    }
  }

  const bodies = {};
  for (const c of concepts) {
    bodies[c.id] = c.body;
  }

  const types = Array.from(new Set(concepts.map(c => c.type))).sort();

  return {
    nodes,
    edges,
    bodies,
    types,
    palette: TYPE_PALETTE
  };
}

function printHelp() {
  console.log(`
OKF Visualize (v0.2) — Interactive Cytoscape.js Knowledge Graph Generator
Usage: node okf-visualize/scripts/visualize.js [options]

Options:
  --bundle <path>        Path to the OKF bundle directory (default: 'docs/okf' or 'okf').
  --out <path>           Output HTML file path (default: '<bundle>/viz.html').
  --no-open              Generate viz.html without opening a browser window.
  -h, --help             Show this help message and exit.
`);
}

function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const args = parseArgs();
  if (!args.bundle) {
    const defaultBundle = fs.existsSync(path.resolve('docs/okf'))
      ? path.resolve('docs/okf')
      : (fs.existsSync(path.resolve('okf')) ? path.resolve('okf') : null);
    if (defaultBundle) {
      args.bundle = defaultBundle;
    } else {
      console.error('Error: Missing required argument --bundle');
      process.exit(1);
    }
  }
  
  const bundleRoot = args.bundle;
  const outPath = args.out || path.join(bundleRoot, 'viz.html');

  if (!fs.existsSync(bundleRoot) || !fs.statSync(bundleRoot).isDirectory()) {
    console.error(`Error: Bundle directory not found: ${bundleRoot}`);
    process.exit(1);
  }

  const mdFiles = walkConcepts(bundleRoot, bundleRoot);
  const concepts = [];

  for (const mdPath of mdFiles) {
    const content = fs.readFileSync(mdPath, 'utf8');
    const relativePath = path.relative(bundleRoot, mdPath);
    let conceptId = relativePath.split(path.sep).join('/');
    if (conceptId.endsWith('.md')) {
      conceptId = conceptId.slice(0, -3);
    }

    const { frontmatter, body } = parseFrontmatterWithBody(content);
    if (!frontmatter.type) {
      // Conformance check: OKF documents must contain a type field
      continue;
    }

    let tags = frontmatter.tags || [];
    if (!Array.isArray(tags)) {
      tags = [String(tags)];
    }

    let sources = frontmatter.sources || [];
    if (!Array.isArray(sources)) {
      sources = [sources];
    }

    const links = extractLinks(body || '', path.dirname(mdPath), bundleRoot);
    const candidatePathFields = [];
    for (const src of sources) {
      const rawResource = typeof src === 'string' ? src : (src && src.resource);
      if (rawResource) candidatePathFields.push(rawResource);
    }
    if (frontmatter.computation) candidatePathFields.push(frontmatter.computation);
    if (frontmatter.executor && frontmatter.executor.resource) candidatePathFields.push(frontmatter.executor.resource);
    if (frontmatter.attester && frontmatter.attester.resource) candidatePathFields.push(frontmatter.attester.resource);

    for (const rawResource of candidatePathFields) {
      if (typeof rawResource === 'string' && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(rawResource)) {
        if (rawResource.startsWith('/') || rawResource.startsWith('./') || rawResource.startsWith('../') || rawResource.endsWith('.md')) {
          let cleanTarget = rawResource;
          if (cleanTarget.startsWith('/')) {
            cleanTarget = cleanTarget.slice(1);
          } else {
            try {
              const docDir = path.dirname(mdPath);
              const resolved = path.resolve(docDir, cleanTarget);
              cleanTarget = path.relative(bundleRoot, resolved);
            } catch (e) {}
          }
          let rel = cleanTarget.split(path.sep).join('/');
          if (rel.endsWith('.md')) {
            rel = rel.slice(0, -3);
          }
          if (rel && !links.includes(rel)) {
            links.push(rel);
          }
        }
      }
    }

    concepts.push({
      id: conceptId,
      type: String(frontmatter.type || 'Unknown'),
      title: String(frontmatter.title || conceptId),
      description: String(frontmatter.description || ''),
      resource: String(frontmatter.resource || ''),
      tags: tags.map(String),
      body: body || '',
      links_to: links,
      status: frontmatter.status || 'stable',
      stale_after: frontmatter.stale_after || '',
      verified: frontmatter.verified || [],
      generated: frontmatter.generated || {},
      sources: sources,
      usage_window: frontmatter.usage_window || null,
      runtime: frontmatter.runtime || '',
      parameters: frontmatter.parameters || [],
      computation: frontmatter.computation || '',
      executor: frontmatter.executor || null,
      attester: frontmatter.attester || null
    });
  }

  const graph = buildGraph(concepts);
  const templateDir = path.dirname(__dirname);
  const templatePath = path.join(templateDir, 'templates', 'viz.html');
  const cssPath = path.join(templateDir, 'static', 'viz.css');
  const jsPath = path.join(templateDir, 'static', 'viz.js');

  const template = fs.readFileSync(templatePath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const js = fs.readFileSync(jsPath, 'utf8');
  const name = path.basename(bundleRoot);

  const html = template
    .replace('/*__VIZ_CSS__*/', () => css)
    .replace('/*__VIZ_JS__*/', () => js)
    .replace('__BUNDLE_NAME__', () => JSON.stringify(name))
    .replace('__BUNDLE_DATA__', () => JSON.stringify(graph));

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');

  console.log(JSON.stringify({
    success: true,
    concepts: concepts.length,
    edges: graph.edges.length,
    bytes: Buffer.byteLength(html, 'utf8'),
    output: outPath
  }));
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter: parseFrontmatterWithBody,
  extractLinks,
  buildGraph
};
