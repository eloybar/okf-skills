const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const os = require('os');
const {
  stripCodeFromBody,
  extractLinks,
  extractFootnoteRefs,
  isLogArchiveFile,
  isReservedBundleFile
} = require('./lib/link-parser.js');
const {
  compareVersions,
  checkSkillsVersion,
  auditSteeringNotices
} = require('./lib/steering-audit.js');

const {
  parseFrontmatter,
  detectRuntimeMetadata,
  resolveTelemetryPath,
  resolveTelemetryArchivePath,
  recordTelemetry,
  resolveResourceLocalPath,
  canonicalPath,
  resetGitCaches,
  getGitTopLevel,
  resolveGitScope,
  getRepoCommitTimeMap,
  getRepoDirtySet,
  getRepoDirtyOrigEntries,
  getGitCommitISO,
  getGitLastModifiedISO,
  isPathDirty,
  isCoModifiedInLatestCommit,
  getEffectiveConceptTime,
  getResourceEffectiveModifiedISO
} = require('./lib/okf-core.js');





function resolveWorkspaceAndBundle(args) {
  const cwd = process.cwd();
  const bundleIdx = args.indexOf('--bundle');
  let rawBundleArg = (bundleIdx !== -1 && args[bundleIdx + 1]) ? args[bundleIdx + 1] : null;
  if (!rawBundleArg) {
    const valueFlags = new Set(['--bundle', '--telemetry']);
    for (let i = 0; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i++;
        continue;
      }
      if (!args[i].startsWith('-')) {
        rawBundleArg = args[i];
        break;
      }
    }
  }

  if (rawBundleArg) {
    const candidate = path.resolve(cwd, rawBundleArg);
    let bundleRoot = candidate;
    if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'docs', 'okf'))) {
      bundleRoot = path.join(candidate, 'docs', 'okf');
    } else if (!fs.existsSync(path.join(candidate, 'index.md')) && fs.existsSync(path.join(candidate, 'okf'))) {
      bundleRoot = path.join(candidate, 'okf');
    }
    if (fs.existsSync(bundleRoot)) {
      const parentDir = path.dirname(bundleRoot);
      const derivedRoot = path.basename(parentDir).toLowerCase() === 'docs'
        ? path.dirname(parentDir)
        : parentDir;
      return { workspaceRoot: derivedRoot, bundleRoot };
    }
    return { workspaceRoot: cwd, bundleRoot };
  }

  let bundleRoot = path.join(cwd, 'docs', 'okf');
  if (!fs.existsSync(bundleRoot)) {
    bundleRoot = path.join(cwd, 'okf');
  }
  return { workspaceRoot: cwd, bundleRoot };
}



const FRONTIER_EXTENSIONS = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php',
  '.sql', '.graphql', '.gql', '.proto', '.sh', '.ps1',
  '.vue', '.svelte'
]);

const VALID_STATUSES = new Set(['draft', 'stable', 'deprecated']);

function scanAndLint(dir, bundleRoot, workspaceRoot, checkDrift, strictLinks = false, results = { errors: [], warnings: [], filesChecked: 0, documentedResources: new Set() }) {
  if (!results.documentedResources) {
    results.documentedResources = new Set();
  }
  if (!fs.existsSync(dir)) return results;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      scanAndLint(fullPath, bundleRoot, workspaceRoot, checkDrift, strictLinks, results);
    } else if (stat.isFile() && file.endsWith('.md')) {
      // Reserved files validation (§8, §9, §11)
      if (file === 'index.md') {
        const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
        const content = fs.readFileSync(fullPath, 'utf8');
        const isRoot = path.resolve(fullPath) === path.resolve(path.join(bundleRoot, 'index.md'));
        const fm = parseFrontmatter(content);
        if (fm) {
          if (!isRoot) {
            results.errors.push(`[${relativePath}] Error: Only the bundle-root index.md may contain frontmatter (§8, §12).`);
          } else {
            const keys = Object.keys(fm);
            for (const k of keys) {
              if (k !== 'okf_version') {
                results.warnings.push(`[${relativePath}] Warning: Bundle-root index.md should only carry 'okf_version' frontmatter key (§12). Found '${k}'.`);
              }
            }
          }
        }
        continue;
      }
      if (file === 'log.md' || isLogArchiveFile(fullPath, bundleRoot)) {
        const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.startsWith('## ')) {
            const dateStr = line.slice(3).trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
              results.warnings.push(`[${relativePath}:${i + 1}] Warning: Log date heading '${line}' does not use standard ISO 8601 YYYY-MM-DD form (§9). Run okf-upgrade to normalize.`);
            }
          }
        }
        continue;
      }

      results.filesChecked++;
      const relativePath = path.relative(bundleRoot, fullPath).replace(/\\/g, '/');
      const content = fs.readFileSync(fullPath, 'utf8');
      const fm = parseFrontmatter(content);

      // 1. Conformance check (§11)
      if (!fm) {
        results.errors.push(`[${relativePath}] Error: Missing or unparseable YAML frontmatter block.`);
        continue;
      }
      if (!fm.type) {
        results.errors.push(`[${relativePath}] Error: YAML frontmatter missing 'type' key.`);
      }

      // 1b. Lifecycle status validation (§5.4)
      if (fm.status && !VALID_STATUSES.has(String(fm.status).toLowerCase())) {
        results.warnings.push(`[${relativePath}] Warning: Non-standard 'status: ${fm.status}' (§5.4 expects draft, stable, or deprecated).`);
      }

      // 1c. Actor format checks (§5.1, §7)
      if (fm.generated && fm.generated.by && typeof fm.generated.by === 'string') {
        if (fm.generated.by.startsWith('agent:')) {
          results.warnings.push(`[${relativePath}] Warning: 'generated.by' uses non-standard '${fm.generated.by}'. OKF v0.2 actor convention (§7) uses <producer>/<version> for agents (without 'agent:' prefix), human:<id>, or process:<id>. Run okf-upgrade to normalize.`);
        }
      }
      if (fm.verified) {
        const verifiers = Array.isArray(fm.verified) ? fm.verified : [fm.verified];
        verifiers.forEach(v => {
          if (v && typeof v.by === 'string' && v.by.startsWith('agent:')) {
            results.warnings.push(`[${relativePath}] Warning: 'verified.by' uses non-standard '${v.by}'. OKF v0.2 actor convention (§7) uses <producer>/<version> for agents (without 'agent:' prefix), human:<id>, or process:<id>. Run okf-maintain --upgrade to normalize.`);
          }
        });
      }

      // 1d. Provenance sources & footnote attribution checks (§5.1)
      const definedSourceIds = new Set();
      if (Array.isArray(fm.sources)) {
        fm.sources.forEach((src, idx) => {
          if (src && typeof src === 'object') {
            if (!src.resource) {
              results.warnings.push(`[${relativePath}] Warning: 'sources[${idx}]' is missing required 'resource' field (§5.1).`);
            }
            if (src.id) {
              definedSourceIds.add(String(src.id));
            }
            if (typeof src.author === 'string' && src.author.startsWith('agent:')) {
              results.warnings.push(`[${relativePath}] Warning: 'sources[${idx}].author' uses non-standard '${src.author}'. OKF v0.2 actor convention (§7) uses <producer>/<version> without 'agent:' prefix. Run okf-upgrade to normalize.`);
            }
          }
        });
      }
      const footnoteRefs = extractFootnoteRefs(content);
      for (const fnId of footnoteRefs) {
        if (!definedSourceIds.has(fnId)) {
          results.warnings.push(`[${relativePath}] Warning: Body references footnote '[^${fnId}]' which is not defined in 'sources[].id' (§5.1).`);
        }
      }

      // 2. Link Integrity check (§6.1)
      const links = extractLinks(content);
      for (const link of links) {
        let targetPath;
        if (link.target.startsWith('/')) {
          targetPath = path.join(bundleRoot, link.target.slice(1));
        } else {
          targetPath = path.join(path.dirname(fullPath), link.target);
        }
        if (!fs.existsSync(targetPath)) {
          if (strictLinks) {
            results.errors.push(`[${relativePath}] Error: Broken concept link to '${link.target}'. Target does not exist.`);
          } else {
            results.warnings.push(`[${relativePath}] Warning: Broken concept link to '${link.target}'. Target does not exist. (OKF v0.2 §6.1 tolerates broken links; use --strict-links to fail build)`);
          }
        }

        // 2b. Refer by Name check: flag bare paths/URLs as warnings
        const labelLower = link.label.toLowerCase();
        const targetName = path.basename(link.target).toLowerCase();
        const isBare = !link.label ||
                       labelLower === targetName ||
                       labelLower === link.target.toLowerCase() ||
                       labelLower.endsWith('.md') ||
                       labelLower.startsWith('/') ||
                       /^https?:\/\//i.test(link.label);
        
        if (isBare) {
          results.warnings.push(`[${relativePath}] Warning: Bare or non-descriptive link label '${link.label}' used for target '${link.target}'. Prefer using a descriptive name label (e.g. [Database Ingestion](/concepts/db-ingestion.md)).`);
        }
      }

      // 3. Concept Drift check & Documented Resource tracking (§6.2 & §10.2)
      const isDeprecated = fm.status === 'deprecated' || relativePath.startsWith('archive/');
      const lastModified = fm.timestamp || (fm.generated && fm.generated.at);
      const resourcesToCheck = [];
      if (fm.resource) {
        const localRes = resolveResourceLocalPath(fm.resource, workspaceRoot, bundleRoot);
        if (localRes) {
          resourcesToCheck.push({ path: fm.resource, label: `Resource file '${path.basename(localRes)}'`, checkExists: true });
        }
      }
      if (Array.isArray(fm.sources)) {
        fm.sources.forEach((src) => {
          const rawResource = typeof src === 'string' ? src : (src && src.resource);
          const localSrc = resolveResourceLocalPath(rawResource, workspaceRoot, bundleRoot);
          if (localSrc) {
            const relSource = path.relative(workspaceRoot, localSrc).replace(/\\/g, '/');
            const displaySource = (rawResource && !/^file:/i.test(rawResource)) ? rawResource.replace(/\\/g, '/') : (relSource || path.basename(localSrc));
            const label = (src && typeof src === 'object' && src.title) ? `Source '${src.title}'` : `Source '${displaySource}'`;
            resourcesToCheck.push({ path: rawResource, label, checkExists: true });
          }
        });
      }
      if (fm.computation) {
        const localComp = resolveResourceLocalPath(fm.computation, workspaceRoot, bundleRoot);
        if (localComp) {
          resourcesToCheck.push({ path: fm.computation, label: `Computation file '${path.basename(localComp)}'` });
        }
      }
      if (fm.executor && fm.executor.resource) {
        const localExec = resolveResourceLocalPath(fm.executor.resource, workspaceRoot, bundleRoot);
        if (localExec) {
          resourcesToCheck.push({ path: fm.executor.resource, label: `Executor file '${path.basename(localExec)}'` });
        }
      }
      if (fm.attester && fm.attester.resource) {
        const localAtt = resolveResourceLocalPath(fm.attester.resource, workspaceRoot, bundleRoot);
        if (localAtt) {
          resourcesToCheck.push({ path: fm.attester.resource, label: `Attester file '${path.basename(localAtt)}'` });
        }
      }

      const deduplicatedResources = [];
      const seenResolvedPaths = new Set();
      for (const item of resourcesToCheck) {
        const resolvedBound = resolveResourceLocalPath(item.path, workspaceRoot, bundleRoot);
        if (resolvedBound) {
          const normKey = path.resolve(resolvedBound).toLowerCase();
          if (seenResolvedPaths.has(normKey)) continue;
          seenResolvedPaths.add(normKey);
          deduplicatedResources.push({ ...item, resolvedBound });
          results.documentedResources.add(path.relative(workspaceRoot, resolvedBound).replace(/\\/g, '/').toLowerCase());
          results.documentedResources.add(normKey);
          if (!isDeprecated && item.checkExists && !fs.existsSync(resolvedBound)) {
            const relMissing = path.relative(workspaceRoot, resolvedBound).replace(/\\/g, '/');
            results.warnings.push(`[${relativePath}] Warning: Missing local resource. ${item.label} ('${relMissing}') does not exist on disk. Update concept bindings or run okf-prune.`);
          }
        }
      }

      if (checkDrift && lastModified && !isDeprecated) {
        const effectiveConceptTime = getEffectiveConceptTime(fullPath, lastModified, workspaceRoot);
        const declaredConceptTime = new Date(lastModified);
        for (const res of deduplicatedResources) {
          const resolvedPath = res.resolvedBound;
          if (resolvedPath && fs.existsSync(resolvedPath) && effectiveConceptTime && !isReservedBundleFile(resolvedPath, bundleRoot)) {
            if (isCoModifiedInLatestCommit(fullPath, resolvedPath, workspaceRoot)) {
              continue;
            }
            const gitTimeStr = getResourceEffectiveModifiedISO(resolvedPath, workspaceRoot, bundleRoot);
            if (gitTimeStr) {
              const gitTime = new Date(gitTimeStr);
              if (gitTime > effectiveConceptTime) {
                results.warnings.push(`[${relativePath}] Warning: Concept drift detected. ${res.label} was modified on ${gitTime.toISOString()} but the concept's timestamp/generated.at is ${declaredConceptTime.toISOString()}. Run okf-maintain to sync.`);
              }
            }
          }
        }
      }

      // 3b. Freshness / Stale After check (OKF v0.2 §5.5)
      if (fm.stale_after && !isDeprecated) {
        const staleDate = new Date(fm.stale_after);
        if (!isNaN(staleDate.getTime()) && Date.now() >= staleDate.getTime()) {
          results.warnings.push(`[${relativePath}] Warning: Concept is stale. 'stale_after' threshold (${staleDate.toISOString()}) has passed. Concept requires re-verification.`);
        }
      }

      // 4. Attested Computation checks (§10.2 & §10.3)
      if (fm.type === 'Attested Computation') {
        if (!fm.runtime) {
          results.errors.push(`[${relativePath}] Error: Attested Computation missing 'runtime' key.`);
        }
        const hasBodyComputationHeading = /^#+\s+Computation\b/im.test(stripCodeFromBody(content));
        if (!fm.computation && !hasBodyComputationHeading && !isDeprecated) {
          results.warnings.push(`[${relativePath}] Warning: Attested Computation provides neither a frontmatter 'computation' file path nor a '# Computation' section in the body (§10.3).`);
        }
        if (fm.computation) {
          const compPath = resolveResourceLocalPath(fm.computation, workspaceRoot, bundleRoot);
          if (compPath && !fs.existsSync(compPath)) {
            results.errors.push(`[${relativePath}] Error: Attested Computation 'computation' resource file '${fm.computation}' not found.`);
          }
        }
        if (fm.executor && fm.executor.resource) {
          const execPath = resolveResourceLocalPath(fm.executor.resource, workspaceRoot, bundleRoot);
          if (execPath && !fs.existsSync(execPath)) {
            results.errors.push(`[${relativePath}] Error: Executor resource file '${fm.executor.resource}' not found.`);
          }
        }
        if (fm.attester && fm.attester.resource) {
          const attestPath = resolveResourceLocalPath(fm.attester.resource, workspaceRoot, bundleRoot);
          if (attestPath && !fs.existsSync(attestPath)) {
            results.errors.push(`[${relativePath}] Error: Attester resource file '${fm.attester.resource}' not found.`);
          }
        }
      }
    }
  }

  // Root-level check for modified/added unmapped frontier code files when --drift is enabled
  if (checkDrift && path.resolve(dir) === path.resolve(bundleRoot)) {
    try {
      const origDirtyPaths = getRepoDirtyOrigEntries(workspaceRoot);
      const ignoredTopDirs = new Set([
        '.git', 'node_modules', '.agents', '.claude', '.gemini', 'agent', 'docs',
        'tmp', 'temp', 'scratch', '.scratch', '.idea', '.vscode', '.superpowers', '__pycache__',
        '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv',
        'dist', 'build', 'coverage', '.next', 'target', 'bin', 'obj'
      ]);
      const canonicalWorkspace = canonicalPath(workspaceRoot);
      const bundleRelNorm = path.relative(canonicalWorkspace, canonicalPath(bundleRoot)).replace(/\\/g, '/').toLowerCase();

      for (const absDirty of origDirtyPaths) {
        const relToWorkspace = path.relative(canonicalWorkspace, canonicalPath(absDirty));
        if (!relToWorkspace || relToWorkspace.startsWith('..') || path.isAbsolute(relToWorkspace)) continue;

        const relDirtyPath = relToWorkspace.replace(/\\/g, '/');
        const relDirtyLower = relDirtyPath.toLowerCase();

        const pathSegs = relDirtyPath.split('/');
        const topSeg = pathSegs[0];
        if (pathSegs.some(seg => ignoredTopDirs.has(seg))) continue;
        if (
          pathSegs.some(seg => seg.toLowerCase() === 'assets' || seg.toLowerCase() === 'chunks' || seg.toLowerCase() === 'bundles') &&
          /^.+[-.][A-Za-z0-9_-]{7,16}\.(?:[cm]?js|css)$/.test(path.basename(relDirtyPath))
        ) {
          continue;
        }
        if (fs.existsSync(path.join(workspaceRoot, topSeg, '.git'))) continue;
        if (bundleRelNorm && (relDirtyLower === bundleRelNorm || relDirtyLower.startsWith(bundleRelNorm + '/'))) continue;

        const ext = path.extname(relDirtyPath).toLowerCase();
        if (!FRONTIER_EXTENSIONS.has(ext)) continue;

        if (!fs.existsSync(absDirty) || !fs.statSync(absDirty).isFile()) continue;

        const absDirtyLower = absDirty.toLowerCase();
        let isBound = results.documentedResources.has(relDirtyLower) || results.documentedResources.has(absDirtyLower);
        if (!isBound) {
          for (const docEntry of results.documentedResources) {
            if (relDirtyLower.startsWith(docEntry + '/') || absDirtyLower.startsWith(docEntry + path.sep)) {
              isBound = true;
              break;
            }
          }
        }

        if (!isBound) {
          results.warnings.push(
            `[Drift Warning] Modified workspace file '${relDirtyPath}' is not bound to any OKF concept's 'resource' or 'sources' frontmatter (currently in '## Not yet specified'). Update or create a concept to document this change.`
          );
        }
      }
    } catch (e) {
      // Ignore git status errors in non-git workspaces
    }
  }

  return results;
}

const INSTALLED_VERSION = '1.10.0';

function printHelp() {
  console.log(`
OKF Lint (v0.2) — Static Conformance, Link Integrity & Concept Drift Analyzer
Usage: node okf-lint/scripts/lint.js [options]

Options:
  --drift                Enable Git commit + uncommitted working-tree concept drift and unmapped file checks.
  --strict-links         Treat broken internal concept links as hard errors instead of warnings (§6.1).
  --bundle <path>        Custom OKF bundle path (default: 'docs/okf' or 'okf').
  --json                 Output structured JSON report.
  -h, --help             Show this help message and exit.
`);
}

async function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const outputJson = args.includes('--json');
  if (!outputJson && process.env.OKF_INTERNAL_CALL !== '1') {
    await checkSkillsVersion(INSTALLED_VERSION);
  }
  const checkDrift = args.includes('--drift');
  const strictLinks = args.includes('--strict-links') || args.includes('--strict');
  
  const { workspaceRoot, bundleRoot } = resolveWorkspaceAndBundle(args);

  if (!fs.existsSync(bundleRoot)) {
    if (outputJson) {
      console.log(JSON.stringify({ success: false, error: `OKF bundle not found in docs/okf or okf. Checked path: ${bundleRoot}` }, null, 2));
    } else {
      console.error(`Error: OKF bundle not found in docs/okf or okf. Checked path: ${bundleRoot}`);
    }
    process.exit(1);
  }

  if (!outputJson) {
    console.log(`Starting OKF Linting in: ${bundleRoot}`);
    if (checkDrift) {
      console.log(`Git-based concept drift analysis enabled (--drift)`);
    }
    if (strictLinks) {
      console.log(`Strict link integrity enabled (--strict-links)`);
    }
    console.log(`----------------------------------------`);
  }

  const results = scanAndLint(bundleRoot, bundleRoot, workspaceRoot, checkDrift, strictLinks);

  const TARGET_STEERING_VERSION = '1.10.0';
  results.warnings.push(...auditSteeringNotices(workspaceRoot, TARGET_STEERING_VERSION));

  const durationMs = Date.now() - startTime;
  const driftCount = results.warnings.filter(w => w.includes('Concept drift detected') || w.includes('[Drift Warning]')).length;
  const anomalies = [];
  if (durationMs > (checkDrift ? 4000 : 2000)) anomalies.push('slow_exec');
  if (results.errors.length > 0) anomalies.push('lint_error');
  recordTelemetry({
    skill: 'okf-lint',
    workspaceRoot,
    checkDrift,
    filesChecked: results.filesChecked,
    errorsCount: results.errors.length,
    warningsCount: results.warnings.length,
    driftCount,
    durationMs,
    anomalies
  }, args);

  if (outputJson) {
    const jsonOutput = {
      success: results.errors.length === 0,
      bundleRoot,
      filesChecked: results.filesChecked,
      errors: results.errors,
      warnings: results.warnings,
      driftCount,
      staleCount: results.warnings.filter(w => w.includes('Concept is stale')).length
    };
    console.log(JSON.stringify(jsonOutput, null, 2));
    process.exit(results.errors.length === 0 ? 0 : 1);
  }

  console.log(`Files checked: ${results.filesChecked}`);
  console.log(`Errors found:  ${results.errors.length}`);
  console.log(`Warnings:      ${results.warnings.length}`);
  console.log(`----------------------------------------`);

  if (results.warnings.length > 0) {
    console.log(`Warnings:`);
    results.warnings.forEach(w => console.log(`  ${w}`));
    console.log(`----------------------------------------`);
  }

  if (results.errors.length > 0) {
    console.log(`Errors (Build Failure):`);
    results.errors.forEach(e => console.error(`  ${e}`));
    console.log(`----------------------------------------`);
    process.exit(1);
  }

  console.log(`OKF Linting Passed Successfully! 🎉`);
}

if (require.main === module) {
  main();
}

module.exports = {
  parseFrontmatter,
  scanAndLint,
  resetGitCaches,
  compareVersions,
  getRepoCommitTimeMap,
  recordTelemetry
};
