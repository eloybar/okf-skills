'use strict';

const fs = require('fs');
const path = require('path');

function findLogFiles(dir, list = []) {
  if (!fs.existsSync(dir)) return list;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      if (file.toLowerCase() === 'archive') continue;
      findLogFiles(fullPath, list);
    } else if (stat.isFile() && file.toLowerCase() === 'log.md') {
      list.push(fullPath);
    }
  }
  return list;
}

function normalizeLogFile(logPath) {
  if (!fs.existsSync(logPath)) return false;
  const content = fs.readFileSync(logPath, 'utf8');
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  let modified = false;

  const headerLines = [];
  const dateSections = [];
  let currentDate = null;
  let currentItems = [];
  let inDateSections = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (/`agent:([^`\s]+)`/.test(line)) {
      line = line.replace(/`agent:([^`\s]+)`/g, '`$1`');
      modified = true;
    }

    const headingMatch = line.match(/^##\s*(\d{4}-\d{2}-\d{2})(?:T[0-9:Z\+\.\-]+)?(.*)$/);
    const bulletDateMatch = line.match(/^[\-\*]\s*(?:\*\*|\[)?(\d{4}-\d{2}-\d{2})(?:T[0-9:Z\+\.\-]+)?(?:\*\*|\])?\s*(?:—|--|-|:)\s*(.+)$/);

    if (headingMatch) {
      inDateSections = true;
      if (line !== `## ${headingMatch[1]}`) {
        modified = true;
      }
      if (currentDate) {
        dateSections.push({ date: currentDate, items: currentItems });
      }
      currentDate = headingMatch[1];
      currentItems = [];
    } else if (bulletDateMatch) {
      inDateSections = true;
      modified = true;
      const bDate = bulletDateMatch[1];
      const bBody = bulletDateMatch[2].trim();
      if (currentDate === bDate) {
        currentItems.push(`- ${bBody}`);
      } else {
        if (currentDate) {
          dateSections.push({ date: currentDate, items: currentItems });
        }
        currentDate = bDate;
        currentItems = [`- ${bBody}`];
      }
    } else if (inDateSections) {
      currentItems.push(line);
    } else {
      headerLines.push(line);
    }
  }
  if (currentDate) {
    dateSections.push({ date: currentDate, items: currentItems });
  }

  const hasDuplicateConsecutiveDates = dateSections.some((sec, idx) => idx > 0 && sec.date === dateSections[idx - 1].date);
  if (!modified && !hasDuplicateConsecutiveDates) {
    return false;
  }

  const mergedSections = [];
  for (const sec of dateSections) {
    const last = mergedSections[mergedSections.length - 1];
    const cleanSecItems = sec.items.join('\n').trim();
    if (last && last.date === sec.date) {
      if (cleanSecItems) {
        last.items = (last.items + '\n\n' + cleanSecItems).trim();
      }
      modified = true;
    } else {
      mergedSections.push({ date: sec.date, items: cleanSecItems });
    }
  }

  let out = headerLines.join('\n').trim() + '\n\n';
  for (let i = 0; i < mergedSections.length; i++) {
    const sec = mergedSections[i];
    out += `## ${sec.date}\n`;
    if (sec.items) {
      out += sec.items + '\n\n';
    } else {
      out += '\n';
    }
  }

  const finalOut = out.trimEnd() + '\n';
  fs.writeFileSync(logPath, eol === '\r\n' ? finalOut.replace(/\n/g, '\r\n') : finalOut, 'utf8');
  return true;
}

function autoFixBareLinks(body, bundleRoot, currentFilePath, parseFrontmatter) {
  // Split body by code blocks (```...```) to avoid modifying code blocks
  const parts = body.split(/(```[\s\S]*?```)/g);
  let modified = false;

  for (let i = 0; i < parts.length; i++) {
    // If the part is a code block, skip it
    if (parts[i].startsWith('```')) {
      continue;
    }

    // Replace links in non-code parts
    parts[i] = parts[i].replace(/\[([^\]]*)\]\(([^)\s]+\.md)(#[A-Za-z0-9_\-]*)?\)/g, (match, label, target, hash) => {
      const cleanLabel = label.replace(/`/g, '').trim();
      const labelLower = cleanLabel.toLowerCase();
      const targetName = path.basename(target).toLowerCase();
      const isBare = !cleanLabel ||
                     labelLower === targetName ||
                     labelLower === target.toLowerCase() ||
                     labelLower.endsWith('.md') ||
                     labelLower.startsWith('/') ||
                     /^https?:\/\//i.test(cleanLabel);

      if (isBare) {
        let targetPath;
        if (target.startsWith('/')) {
          targetPath = path.join(bundleRoot, target.slice(1));
        } else {
          targetPath = path.join(path.dirname(currentFilePath), target);
        }

        if (fs.existsSync(targetPath)) {
          try {
            const targetContent = fs.readFileSync(targetPath, 'utf8');
            const targetFm = parseFrontmatter(targetContent);
            if (targetFm && targetFm.title) {
              modified = true;
              const cleanHash = hash || '';
              console.log(`[+] ${path.basename(currentFilePath)}: Auto-fixed bare link [${label}](${target}${cleanHash}) -> [${targetFm.title}](${target}${cleanHash})`);
              return `[${targetFm.title}](${target}${cleanHash})`;
            }
          } catch (e) {
            // Ignore errors reading target file
          }
        }
      }
      return match;
    });
  }

  return { newBody: parts.join(''), modified };
}

module.exports = {
  findLogFiles,
  normalizeLogFile,
  autoFixBareLinks
};
