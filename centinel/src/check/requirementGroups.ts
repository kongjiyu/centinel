import { featureDisplayName, groupReviewFeatures, type ReviewFeature } from '../reviewFeatures';
import type { ReviewAnalysisMap } from '../reviewHarness';
import type { Artifact, Finding, Requirement, RequirementCandidate, SourceLocator } from '../types';
import type { AutoTestEntry } from '../autotest/types';
import { documentType } from './runner';

export function isRequirementsDocument(artifact: Artifact) {
  return artifact.type === 'requirement' || documentType(artifact.fileName.split(/[/\\]/).at(-1) ?? '') === 'requirement';
}

export function isRequirementDiscoverySource(artifact: Artifact) {
  return !artifact.currency?.deprecated && (artifact.source === 'documents' || artifact.source === 'drive' && artifact.type !== 'source_code' && artifact.type !== 'coding_standard'
    || (isRequirementsDocument(artifact) && /\.(?:md|markdown|txt|pdf|docx?|json|csv|ya?ml)$/i.test(artifact.fileName)));
}

export type RequirementGroup = {
  key: string;
  title: string;
  source?: SourceLocator;
  primary: boolean;
  candidates: RequirementCandidate[];
  requirements: Requirement[];
  implementation: ReviewFeature[];
  possibleImplementation?: ReviewFeature[];
};

const normalizeRequirementRef = (value: string) => value.trim().toLowerCase().replace(/[\s_]+/g, '-');
const documentedRef = (value: string) => value.match(/^\s*#*\s*(REQ[-_\s]?\d+)\b/i)?.[1]?.replace(/^REQ[-_\s]?/i, 'REQ-');

function requirementAliases(value: string) {
  const ref = documentedRef(value);
  return [normalizeRequirementRef(value), ...(ref ? [normalizeRequirementRef(ref)] : [])];
}

/** A saved test can count once. Ambiguous references stay visible without assigning them to a sibling. */
export function linkRequirementTests(groups: RequirementGroup[], sources: Map<string, SourceLocator>, tests: AutoTestEntry[]) {
  const byItem = new Map<string, AutoTestEntry[]>();
  const unmatched = new Map<string, AutoTestEntry[]>();
  const index = new Map<string, Set<string>>();
  const addAliases = (key: string, aliases: string[]) => {
    for (const alias of aliases) {
      if (!alias) continue;
      const keys = index.get(alias) ?? new Set<string>();
      keys.add(key);
      index.set(alias, keys);
    }
  };
  for (const group of groups) {
    for (const row of group.requirements) addAliases(row.id, [normalizeRequirementRef(row.id), ...requirementAliases(row.title)]);
    for (const row of group.candidates) addAliases(row.id, requirementAliases(row.title));
  }
  const headings = new Map<string, Set<string>>();
  for (const group of groups) {
    const rows = [
      ...group.requirements.map(row => ({ id: row.id, source: sources.get(row.id) })),
      ...group.candidates.filter(row => row.kind === 'requirement').map(row => ({ id: row.id, source: row.sourceLocator })),
    ];
    const refs = new Set([...rows.map(row => row.source), group.source].flatMap(source => {
      const ref = documentedRef(source?.section ?? '');
      return ref ? [normalizeRequirementRef(ref)] : [];
    }));
    for (const ref of refs) {
      const keys = headings.get(ref) ?? new Set<string>();
      const matchingRows = rows.filter(row => normalizeRequirementRef(documentedRef(row.source?.section ?? '') ?? '') === ref);
      keys.add(matchingRows.length === 1 ? matchingRows[0].id : `group:${group.key}`);
      headings.set(ref, keys);
    }
  }
  for (const test of tests) {
    if (test.kind === 'unit' || !test.requirementRef?.trim()) continue;
    const ref = normalizeRequirementRef(documentedRef(test.requirementRef) ?? test.requirementRef);
    const keys = index.get(ref) ?? headings.get(ref);
    if (keys?.size !== 1 && test.state !== 'failed' && test.state !== 'passed') continue;
    const target = keys?.size === 1 ? byItem : unmatched;
    const key = keys?.size === 1 ? [...keys][0] : ref;
    const linked = target.get(key);
    if (linked) linked.push(test);
    else target.set(key, [test]);
  }
  return { byItem, unmatched };
}

function sectionTitle(locator: SourceLocator) {
  const section = locator.section?.trim().replace(/^#+\s*/, '');
  return section?.replace(/^REQ[-\s]?\d+\b\s*[:.\-–—]?\s*/i, '').trim() || section;
}

function behaviorWords(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(?:a|an|the)\s+/g, '').replace(/\b(?:places?|placing|creates?|creating)\b/g, 'create')
    .replace(/\b(?:log\s*in|signs?\s+in|signing\s+in)\b/g, 'sign in').trim();
}

function nameMatches(feature: ReviewFeature, rows: RequirementCandidate[]) {
  // Whole phrases give a useful suggestion without treating a shared noun as proof of a link.
  if (!feature.label.startsWith('Exported operation ')) return false;
  const name = behaviorWords(featureDisplayName(feature.label));
  if (!name.includes(' ')) return false;
  return rows.some(row => [row.sourceLocator.section, row.title, row.statement].some(text =>
    text && ` ${behaviorWords(text)} `.includes(` ${name} `)));
}

export function groupProjectRequirements(documents: Artifact[], candidates: RequirementCandidate[], requirements: Requirement[],
  analysisMap?: ReviewAnalysisMap | null, findings: Finding[] = []) {
  const sources = new Map(documents.map(document => [document.id, document]));
  const groups = new Map<string, RequirementGroup>();
  const evidence = new Map<RequirementGroup, RequirementCandidate[]>();
  const kept = new Map(requirements.map(requirement => [requirement.id, requirement]));
  const linkedKept = new Set<string>();
  const sourceByRequirementId = new Map<string, SourceLocator>();
  const active = candidates.filter(candidate => {
    const source = sources.get(candidate.sourceLocator?.artifactId);
    return source && candidate.sourceVersion && (source.contentHash === candidate.sourceVersion || source.versionId === candidate.sourceVersion)
      && (candidate.status === 'pending_confirmation' || (candidate.status === 'confirmed' && kept.has(candidate.confirmedRequirementId ?? '')));
  });
  active.sort((a, b) => Number(isRequirementsDocument(sources.get(b.sourceLocator.artifactId)!))
    - Number(isRequirementsDocument(sources.get(a.sourceLocator.artifactId)!))
    || a.sourceLocator.filePath.localeCompare(b.sourceLocator.filePath)
    || (a.sourceLocator.page ?? 0) - (b.sourceLocator.page ?? 0)
    || (a.sourceLocator.lineStart ?? Infinity) - (b.sourceLocator.lineStart ?? Infinity)
    || a.title.localeCompare(b.title));

  for (const candidate of active) {
    const source = candidate.sourceLocator;
    const title = sectionTitle(source);
    const key = title ? `${source.artifactId}:${title.toLowerCase()}` : candidate.id;
    const group = groups.get(key) ?? { key, title: title || candidate.title, source,
      primary: isRequirementsDocument(sources.get(source.artifactId)!), candidates: [], requirements: [], implementation: [] };
    const requirement = kept.get(candidate.confirmedRequirementId ?? '');
    if (requirement) {
      group.requirements.push(requirement);
      linkedKept.add(requirement.id);
      sourceByRequirementId.set(requirement.id, source);
    } else {
      group.candidates.push(candidate);
    }
    groups.set(key, group);
    const rows = evidence.get(group);
    if (rows) rows.push(candidate);
    else evidence.set(group, [candidate]);
  }
  const ungrouped = requirements.filter(requirement => !linkedKept.has(requirement.id));
  if (ungrouped.length) groups.set('kept', { key: 'kept', title: 'Other kept requirements',
    primary: false, candidates: [], requirements: ungrouped, implementation: [] });

  const unmatched: RequirementGroup[] = [];
  const hasPrimary = documents.some(isRequirementsDocument);
  const hasBasis = [...evidence.keys()].some(group => hasPrimary ? group.primary : true);
  if (analysisMap) for (const { feature, operations } of groupReviewFeatures(analysisMap, findings)) {
    const operationIds = new Set(operations.map(operation => operation.id));
    const related = findings.filter(finding => operationIds.has(finding.location?.sourceLocator?.analysis?.featureId ?? '')
      && finding.location?.sourceLocator?.citationEvidence?.verification !== 'needs_verification');
    const refs = [
      ...operations.flatMap(operation =>
        operation.assessments.flatMap(assessment => assessment.status === 'assessed' ? assessment.evidence ?? [] : [])),
      ...related.flatMap(finding => finding.location?.relatedLocations ?? []),
    ];
    const linkedIds = new Set(related.map(finding => finding.requirementId));
    let matched = false;
    const possible: RequirementGroup[] = [];
    for (const [group, rows] of evidence) {
      if (hasPrimary && !group.primary) continue;
      if (rows.some(row => linkedIds.has(row.confirmedRequirementId ?? '') || refs.some(ref =>
        ref.artifactId === row.sourceLocator.artifactId && ref.sourceVersion === row.sourceVersion
        && row.sourceLocator.lineStart && ref.lineNumber >= row.sourceLocator.lineStart
        && ref.lineNumber <= (row.sourceLocator.lineEnd ?? row.sourceLocator.lineStart)))) {
        group.implementation.push(...operations);
        matched = true;
      } else if (nameMatches(feature, rows)) {
        possible.push(group);
      }
    }
    if (!matched && possible.length === 1) {
      (possible[0].possibleImplementation ??= []).push(...operations);
      matched = true;
    }
    if (!matched && feature.entryPoints.length && (!feature.entryPointStatus || feature.entryPointStatus === 'resolved')
      && /^(?:Route |Exported operation )/.test(feature.label)) {
      unmatched.push({ key: feature.id, title: featureDisplayName(feature.label), primary: false,
        candidates: [], requirements: [], implementation: operations });
    }
  }
  return { groups: [...groups.values()], unmatched, hasBasis, hasPrimary, sourceByRequirementId };
}
