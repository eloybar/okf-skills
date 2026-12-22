'use strict';

const fs = require('fs');
const path = require('path');

function createDriftAnalyzer({
  parseFrontmatter,
  resolveResourceLocalPath,
  isReservedBundleFile,
  getEffectiveConceptTime,
  isCoModifiedInLatestCommit,
  getResourceEffectiveModifiedISO,
  hasConceptSemanticEdit
}) {
  function analyzeConceptDrift({ conceptFiles, bundleRoot, workspaceRoot, healedAssetConcepts = [] }) {
    const documentedResources = new Set();
    const driftedConcepts = [];
    const staleConcepts = [];
    const allConceptRecords = [];

    for (const cFile of conceptFiles) {
      const content = fs.readFileSync(cFile, 'utf8');
      const fm = parseFrontmatter(content);
      if (!fm) continue;

      const relConcept = path.relative(bundleRoot, cFile).replace(/\\/g, '/');

      if (fm.stale_after) {
        const sDate = new Date(fm.stale_after);
        if (!isNaN(sDate.getTime()) && Date.now() >= sDate.getTime()) {
          staleConcepts.push({ file: relConcept, staleAfter: fm.stale_after });
        }
      }

      const resourcesToCheck = [];
      const addCheckedResource = (rawResource, explicitTitle = null) => {
        if (!rawResource || /^https?:\/\//i.test(rawResource)) return;
        const local = resolveResourceLocalPath(rawResource, workspaceRoot, bundleRoot);
        if (!local) return;
        const relSource = path.relative(workspaceRoot, local).replace(/\\/g, '/');
        documentedResources.add(relSource.toLowerCase());
        documentedResources.add(path.resolve(local).toLowerCase());
        const baseLabel = path.basename(local);
        const displaySource = !/^file:/i.test(rawResource) ? rawResource.replace(/\\/g, '/') : (relSource || baseLabel);
        resourcesToCheck.push({
          path: local,
          label: explicitTitle || baseLabel,
          fullLabel: displaySource,
          hasExplicitTitle: Boolean(explicitTitle)
        });
      };

      if (fm.resource) addCheckedResource(fm.resource);
      if (Array.isArray(fm.sources)) {
        fm.sources.forEach(src => {
          const rawResource = typeof src === 'string' ? src : (src && src.resource);
          const explicitTitle = (src && typeof src === 'object' && src.title) ? src.title : null;
          addCheckedResource(rawResource, explicitTitle);
        });
      }
      if (fm.computation) addCheckedResource(fm.computation);
      if (fm.executor && fm.executor.resource) addCheckedResource(fm.executor.resource);
      if (fm.attester && fm.attester.resource) addCheckedResource(fm.attester.resource);

      const baseNameCounts = new Map();
      for (const r of resourcesToCheck) {
        if (r.hasExplicitTitle) continue;
        const key = path.basename(r.path).toLowerCase();
        baseNameCounts.set(key, (baseNameCounts.get(key) || 0) + 1);
      }
      for (const r of resourcesToCheck) {
        if (!r.hasExplicitTitle && (baseNameCounts.get(path.basename(r.path).toLowerCase()) || 0) > 1) {
          r.label = r.fullLabel;
        }
      }

      const lastModified = fm.timestamp || (fm.generated && fm.generated.at);
      const conceptTime = lastModified ? new Date(lastModified) : null;
      const effectiveConceptTime = getEffectiveConceptTime(cFile, lastModified, workspaceRoot);
      allConceptRecords.push({
        file: relConcept,
        fullPath: cFile,
        title: fm.title || path.basename(cFile, '.md'),
        status: fm.status || 'stable',
        absKey: path.resolve(cFile).toLowerCase(),
        conceptTimeIso: (conceptTime && !isNaN(conceptTime.getTime())) ? conceptTime.toISOString() : null,
        effectiveConceptTime,
        resourcesToCheck
      });
    }

    const recordByAbsKey = new Map(allConceptRecords.map(r => [r.absKey, r]));

    for (const rec of allConceptRecords) {
      if (!rec.effectiveConceptTime || isNaN(rec.effectiveConceptTime.getTime())) continue;
      const driftedNonConcepts = [];
      const driftedUpstreamConcepts = [];

      for (const res of rec.resourcesToCheck) {
        if (!fs.existsSync(res.path) || isReservedBundleFile(res.path, bundleRoot)) continue;
        if (isCoModifiedInLatestCommit(rec.fullPath, res.path, workspaceRoot)) continue;
        const gitTimeStr = getResourceEffectiveModifiedISO(res.path, workspaceRoot, bundleRoot);
        if (!gitTimeStr) continue;
        const gitTime = new Date(gitTimeStr);
        if (isNaN(gitTime.getTime()) || gitTime <= rec.effectiveConceptTime) continue;

        const resKey = path.resolve(res.path).toLowerCase();
        if (resKey !== rec.absKey && recordByAbsKey.has(resKey)) {
          driftedUpstreamConcepts.push({
            absKey: resKey,
            label: res.label,
            gitTimeIso: gitTime.toISOString(),
            gitTimeMs: gitTime.getTime()
          });
        } else {
          driftedNonConcepts.push({
            label: res.label,
            gitTimeIso: gitTime.toISOString(),
            gitTimeMs: gitTime.getTime()
          });
        }
      }

      if (driftedNonConcepts.length > 0) {
        const latestDirect = driftedNonConcepts.reduce((best, cur) => (cur.gitTimeMs > best.gitTimeMs ? cur : best), driftedNonConcepts[0]);
        driftedConcepts.push({
          file: rec.file,
          fullPath: rec.fullPath,
          resource: latestDirect.label,
          gitTime: latestDirect.gitTimeIso,
          conceptTime: rec.conceptTimeIso,
          transitive: false
        });
      } else if (driftedUpstreamConcepts.length > 0) {
        const latestUpstream = driftedUpstreamConcepts.reduce((best, cur) => (cur.gitTimeMs > best.gitTimeMs ? cur : best), driftedUpstreamConcepts[0]);
        const upstreamAbsKeys = Array.from(new Set(driftedUpstreamConcepts.map(u => u.absKey)));
        driftedConcepts.push({
          file: rec.file,
          fullPath: rec.fullPath,
          resource: driftedUpstreamConcepts[0].label,
          gitTime: latestUpstream.gitTimeIso,
          conceptTime: rec.conceptTimeIso,
          transitive: true,
          upstreamAbsKey: upstreamAbsKeys[0],
          upstreamAbsKeys
        });
      }
    }

    for (const hc of healedAssetConcepts) {
      if (!driftedConcepts.some(d => d.file === hc.file)) {
        driftedConcepts.push({
          file: hc.file,
          fullPath: hc.fullPath,
          resource: hc.resource,
          gitTime: new Date().toISOString(),
          conceptTime: new Date(0).toISOString(),
          autoHealedAsset: true
        });
      } else {
        const existing = driftedConcepts.find(d => d.file === hc.file);
        if (existing) existing.autoHealedAsset = true;
      }
    }

    const driftedByAbsKey = new Map(driftedConcepts.map(d => [path.resolve(d.fullPath).toLowerCase(), d]));
    let addedTransitive = true;
    while (addedTransitive) {
      addedTransitive = false;
      for (const rec of allConceptRecords) {
        const matchedUpstream = [];
        for (const res of rec.resourcesToCheck) {
          const resKey = path.resolve(res.path).toLowerCase();
          if (resKey !== rec.absKey && driftedByAbsKey.has(resKey)) {
            matchedUpstream.push({ resKey, label: res.label, upstream: driftedByAbsKey.get(resKey) });
          }
        }
        if (matchedUpstream.length === 0) continue;

        if (driftedByAbsKey.has(rec.absKey)) {
          const existing = driftedByAbsKey.get(rec.absKey);
          if (existing && existing.transitive === true) {
            if (!Array.isArray(existing.upstreamAbsKeys)) {
              existing.upstreamAbsKeys = existing.upstreamAbsKey ? [existing.upstreamAbsKey] : [];
            }
            for (const m of matchedUpstream) {
              if (!existing.upstreamAbsKeys.includes(m.resKey)) {
                existing.upstreamAbsKeys.push(m.resKey);
                addedTransitive = true;
              }
            }
            if (!existing.upstreamAbsKey && existing.upstreamAbsKeys.length > 0) {
              existing.upstreamAbsKey = existing.upstreamAbsKeys[0];
            }
          }
          continue;
        }

        let latestUpstreamGitTime = matchedUpstream[0].upstream.gitTime;
        for (const m of matchedUpstream) {
          if (new Date(m.upstream.gitTime) > new Date(latestUpstreamGitTime)) {
            latestUpstreamGitTime = m.upstream.gitTime;
          }
        }
        const upstreamAbsKeys = Array.from(new Set(matchedUpstream.map(m => m.resKey)));
        const transDrift = {
          file: rec.file,
          fullPath: rec.fullPath,
          resource: matchedUpstream[0].label,
          gitTime: latestUpstreamGitTime,
          conceptTime: rec.conceptTimeIso || matchedUpstream[0].upstream.conceptTime,
          transitive: true,
          upstreamAbsKey: upstreamAbsKeys[0],
          upstreamAbsKeys
        };
        driftedConcepts.push(transDrift);
        driftedByAbsKey.set(rec.absKey, transDrift);
        addedTransitive = true;
      }
    }

    return {
      documentedResources,
      driftedConcepts,
      staleConcepts,
      allConceptRecords,
      recordByAbsKey,
      driftedByAbsKey
    };
  }

  function resolveDriftGuardApprovals({
    driftedConcepts,
    driftedByAbsKey,
    recordByAbsKey,
    workspaceRoot,
    ackNoDocChange
  }) {
    const allowedAbsKeys = new Set();
    const semanticEditCache = new Map();

    function isSemanticallyEdited(absKey, fullPath) {
      if (!semanticEditCache.has(absKey)) {
        semanticEditCache.set(absKey, hasConceptSemanticEdit(fullPath, workspaceRoot, { useCachedDirtySet: true }));
      }
      return semanticEditCache.get(absKey);
    }

    function isUpstreamSatisfied(uKey) {
      if (allowedAbsKeys.has(uKey)) return true;
      if (!driftedByAbsKey.has(uKey) && recordByAbsKey.has(uKey)) {
        return isSemanticallyEdited(uKey, recordByAbsKey.get(uKey).fullPath);
      }
      return false;
    }

    for (const drift of driftedConcepts) {
      const absKey = path.resolve(drift.fullPath).toLowerCase();
      if (ackNoDocChange || Boolean(drift.autoHealedAsset) || isSemanticallyEdited(absKey, drift.fullPath)) {
        allowedAbsKeys.add(absKey);
      }
    }

    let grewAllowed = true;
    while (grewAllowed) {
      grewAllowed = false;
      for (const drift of driftedConcepts) {
        const absKey = path.resolve(drift.fullPath).toLowerCase();
        if (allowedAbsKeys.has(absKey) || !drift.transitive) continue;
        const upKeys = Array.isArray(drift.upstreamAbsKeys) && drift.upstreamAbsKeys.length > 0
          ? drift.upstreamAbsKeys
          : (drift.upstreamAbsKey ? [drift.upstreamAbsKey] : []);
        if (upKeys.length > 0 && upKeys.every(isUpstreamSatisfied)) {
          allowedAbsKeys.add(absKey);
          grewAllowed = true;
        }
      }
    }

    return allowedAbsKeys;
  }

  return {
    analyzeConceptDrift,
    resolveDriftGuardApprovals
  };
}

module.exports = { createDriftAnalyzer };
