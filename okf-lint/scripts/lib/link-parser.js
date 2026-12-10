const path = require('path');

function stripCodeFromBody(content) {
  return content
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]+`/g, '');
}

function extractLinks(content) {
  const stripped = content
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\r\n]*\]\([^`\r\n]*`/g, '');

  const links = [];
  const linkRe = /\[([^\]]*)\]\(([^)\s]+\.md)(?:#[A-Za-z0-9_\-]*)?\)/g;
  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    links.push({
      label: match[1].replace(/`/g, '').trim(),
      target: match[2]
    });
  }
  return links;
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

function isReservedBundleFile(filePath, bundleRoot) {
  if (!filePath || !bundleRoot) return false;
  const absFile = path.resolve(filePath).toLowerCase();
  const absBundle = path.resolve(bundleRoot).toLowerCase();
  if (!absFile.startsWith(absBundle + path.sep)) return false;
  const base = path.basename(absFile);
  return base === 'log.md' || base === 'index.md' || base === 'viz.html';
}

module.exports = {
  stripCodeFromBody,
  extractLinks,
  extractFootnoteRefs,
  isReservedBundleFile
};
