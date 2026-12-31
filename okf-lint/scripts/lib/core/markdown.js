'use strict';

const fs = require('fs');
const path = require('path');

function stripCodeFromBody(content) {
  return String(content || '')
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]+`/g, '');
}

function extractLinks(content, options = {}) {
  const mdOnly = options.mdOnly !== false;
  const stripped = String(content || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*\]\([^`\r\n]*`/g, '');
  const links = [];
  const linkRe = mdOnly
    ? /\[([^\]]*)\]\(([^)\s]+\.md)(?:#[A-Za-z0-9_\-]*)?\)/g
    : /\[([^\]]*)\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    links.push({
      label: match[1].replace(/`/g, '').trim(),
      target: match[2]
    });
  }
  return links;
}

function resolveMarkdownLinks(body, docDir, bundleRoot) {
  const out = [];
  const seen = new Set();
  const bundleRootResolved = path.resolve(bundleRoot);
  for (const { target } of extractLinks(body, { mdOnly: true })) {
    if (target.includes('://')) continue;
    try {
      const resolvedPath = target.startsWith('/')
        ? path.join(bundleRootResolved, target)
        : path.resolve(docDir, target);
      let rel = path.relative(bundleRootResolved, resolvedPath).split(path.sep).join('/');
      if (rel.endsWith('.md')) rel = rel.slice(0, -3);
      if (rel && !seen.has(rel)) {
        seen.add(rel);
        out.push(rel);
      }
    } catch (e) {}
  }
  return out;
}

function extractFootnoteRefs(content) {
  const stripped = stripCodeFromBody(content);
  const refs = new Set();
  const fnRe = /\[\^([A-Za-z0-9_-]+)\](?!:)/g;
  let match;
  while ((match = fnRe.exec(stripped)) !== null) {
    refs.add(match[1]);
  }
  return Array.from(refs);
}

function walkConceptFiles(dir, bundleRoot, list = []) {
  if (!fs.existsSync(dir)) return list;
  for (const file of fs.readdirSync(dir)) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      walkConceptFiles(fullPath, bundleRoot, list);
    } else if (stat.isFile() && file.endsWith('.md')) {
      const lower = file.toLowerCase();
      if (lower === 'index.md' || lower === 'log.md') continue;
      list.push(fullPath);
    }
  }
  return list;
}

module.exports = {
  stripCodeFromBody,
  extractLinks,
  resolveMarkdownLinks,
  extractFootnoteRefs,
  walkConceptFiles
};
