import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Artifact } from '../../src/artifacts.js';
import { deriveReviewAnalysisMap } from '../../src/review/featurePathAnalysis.js';
import { planAssessmentBatches } from '../../src/review/assessmentBatches.js';
import {
  ASSESSMENT_VALIDATION_VERSION,
  candidateSupportId,
  validateAssessmentResponse,
  validateFindingEvidence,
  type CandidateSupportAuthority,
} from '../../src/review/assessmentValidation.js';
import { batchRequestIdentity, providerPauseBasisFromJournal, validateCachedBatch, type BatchCacheBasis } from '../../src/review/batchCacheValidation.js';
import { normalizeAndDeduplicateFindings, normalizeModelFindings } from '../../src/review/findings.js';
import { STATIC_REVIEW_MODEL_POLICY_VERSION } from '../../src/review/orchestrator.js';
import { withCitationEvidence } from '../../src/review/evidenceCandidates.js';
import type { EvidenceArtifact } from '../../src/review/evidenceSufficiency.js';
import type { ValidatedBatchCacheRecord } from '../../src/review/batchCheckpoint.js';
import type { ReviewAuditEvent, StaticModelRequest, StaticFindingInput } from '../../src/review/types.js';

const ownerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const originReviewId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sourceText = 'export function checkout(user) { return user.id; }\n';
const sourceHash = crypto.createHash('sha256').update(sourceText).digest('hex');

function fixture() {
  const artifact: Artifact = { id: 'checkout', projectId, versionId: 'checkout-v1', contentHash: sourceHash,
    type: 'source_code', source: 'repository', fileName: 'checkout.ts', filePath: 'src/checkout.ts', originalPath: null,
    createdAt: '2026-10-28T00:00:00.000Z' };
  const evidence: EvidenceArtifact = { artifact, content: sourceText };
  const baseMap = deriveReviewAnalysisMap([evidence]);
  const batch = planAssessmentBatches(baseMap, [evidence]).find(item => item.features.length > 0);
  if (!batch) throw new Error('Fixture did not produce a feature batch.');
  const map = { ...baseMap, features: batch.features };
  const generation = {
    findings: [{
      title: 'Checkout trusts an unverified identity',
      description: 'The function returns the supplied user ID without checking authorization.',
      severity: 'high', category: 'authorization', filePath: artifact.filePath, lineNumber: 1,
      evidence: sourceText.trimEnd(), recommendation: 'Validate authorization before returning the identity.',
      confidence: 'high', domain: 'security', issueType: 'authorization_bypass', logicFlow: [], relatedLocations: [],
      artifactId: artifact.id, requirementId: null, standardId: null, standardRuleId: null, ruleId: null,
      sourceIdentity: artifact.filePath, sourceVersion: artifact.contentHash, sourceLocator: null,
    }],
    featureAssessments: map.features.map(feature => ({ featureId: feature.id,
      assessments: ['security', 'business', 'technical', 'personnel'].map(domain => ({ domain, status: 'assessed',
        outcome: 'no_issue_identified', summary: 'The supplied local operation was inspected.', evidence: feature.entryPoints })) })),
  };
  const candidate = normalizeModelFindings({ findings: generation.findings }).map(finding => ({
    ...finding, artifactId: finding.artifactId ?? artifact.id,
    sourceIdentity: finding.sourceIdentity ?? null, sourceVersion: finding.sourceVersion ?? null,
  }))[0]!;
  const supportRecords = [{
    candidateId: candidateSupportId(batch.id, candidate), claimBoundary: 'local_source' as const, disposition: 'supported' as const,
    trigger: 'The supplied identity reaches the return operation.', consequence: 'An unchecked identity is returned to the caller.',
    references: [{ role: 'sink' as const, artifactId: artifact.id, filePath: artifact.filePath, sourceVersion: artifact.contentHash,
      lineNumber: 1, evidence: sourceText.trimEnd() }], authorityReferences: [], limitation: null,
  }];
  const validatedMap = validateAssessmentResponse(generation, map, { requireCompleteLocalDomains: true, sources: batch.sources });
  const analysisMap = { ...baseMap, features: baseMap.features.map(feature => validatedMap.features.find(item => item.id === feature.id) ?? feature) };
  const ranked = candidate ? [candidate].map(item => withCitationEvidence(item, batch.sources)) : [];
  const evidenceValidated = validateFindingEvidence(ranked, [evidence]);
  const normalized = normalizeAndDeduplicateFindings([], evidenceValidated.findings).model;
  const basis: BatchCacheBasis = { reviewId: originReviewId, projectId, analysisMap,
    findings: normalized.map(finding => ({ ...finding, source: 'model' as const })) };
  const record: ValidatedBatchCacheRecord = {
    version: 1, projectId, ownerId, originReviewId, requestHash: 'a'.repeat(64),
    policyVersion: STATIC_REVIEW_MODEL_POLICY_VERSION, validationVersion: ASSESSMENT_VALIDATION_VERSION,
    providerFingerprint: 'c'.repeat(64), generation, supportRecords,
  };
  const options = {
    projectId, ownerId, requestHash: record.requestHash, providerFingerprint: record.providerFingerprint,
    policyVersion: record.policyVersion, batch, map, evidence: [evidence], authorities: [] as CandidateSupportAuthority[],
    allowedOrigins: new Set([originReviewId]), basis,
    ground: (findings: StaticFindingInput[]) => ({ findings, rejectedRequirementReferences: 0, rejectedStandardReferences: 0 }),
  };
  return { artifact, evidence, baseMap, map, batch, generation, supportRecords, basis, record, options };
}

function providerPauseProof(sample: ReturnType<typeof fixture>): ReviewAuditEvent[] {
  const features = sample.batch.features.map(feature => sample.basis.analysisMap.features.find(item => item.id === feature.id)!).filter(Boolean);
  const batchId = sample.batch.id;
  return [
    { reviewId: originReviewId, projectId, event: 'review_analysis_batch_saved', detail: { batchId, features }, createdAt: '2026-10-28T00:00:01.000Z' },
    { reviewId: originReviewId, projectId, event: 'review_candidate_support_saved', detail: { batchId,
      validationVersion: ASSESSMENT_VALIDATION_VERSION,
      candidates: sample.supportRecords.map(item => ({ candidateId: item.candidateId, claimBoundary: item.claimBoundary, disposition: item.disposition,
        referenceCount: item.references.length, referenceIdentityHash: 'a'.repeat(64) })),
      supportedCount: sample.supportRecords.length, contradictedCount: 0, insufficientCount: 0,
    }, createdAt: '2026-10-28T00:00:02.000Z' },
    { reviewId: originReviewId, projectId, event: 'review_assessment_batch_finished', detail: { batchId, worker: 1, outcome: 'verified' }, createdAt: '2026-10-28T00:00:03.000Z' },
  ];
}

const pausedReview = { id: originReviewId, projectId, status: 'blocked', sourceManifestId: 'source-snapshot-1', progress: { stage: 'provider_paused' } };

describe('validated batch cache identity and direct-parent proof', () => {
  it('accepts only when the current validators and direct parent retain the same supported evidence', () => {
    const sample = fixture();
    expect(validateCachedBatch(sample.record, sample.options)).toMatchObject({
      requestHash: sample.record.requestHash, supportRecords: [{ candidateId: sample.supportRecords[0]!.candidateId, disposition: 'supported' }],
    });
  });

  it('vetoes cache reuse when the direct parent changed a batch assessment outcome', () => {
    const sample = fixture();
    const basis = structuredClone(sample.basis);
    basis.analysisMap.features[0]!.assessments[0]!.outcome = 'potential_gap';
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis })).toThrow('Cache conclusion superseded');
  });

  it('vetoes cache reuse when the direct parent no longer retains a verified finding', () => {
    const sample = fixture();
    const basis = { ...sample.basis, findings: [] };
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis })).toThrow('Cache finding superseded');
    const uncertainBasis = { ...sample.basis, findings: sample.basis.findings.map(finding => ({ ...finding,
      sourceLocator: { ...(finding.sourceLocator ?? {}), citationEvidence: { verification: 'needs_verification' } },
    })) };
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis: uncertainBasis })).toThrow('Cache finding superseded');
  });

  it('reuses a provider-paused checkpoint only with its exact journaled assessment, candidate set, and verified finish', () => {
    const sample = fixture();
    const basis = providerPauseBasisFromJournal(providerPauseProof(sample), pausedReview);
    expect(basis).toMatchObject({ kind: 'provider_pause', reviewId: originReviewId, projectId });
    expect(validateCachedBatch(sample.record, { ...sample.options, basis: basis!, allowedOrigins: new Set([originReviewId]) }))
      .toMatchObject({ originReviewId, supportRecords: [{ candidateId: sample.supportRecords[0]!.candidateId, disposition: 'supported' }] });
  });

  it('rejects an interrupted, missing, mismatched, or non-paused provider proof as a cache hit', () => {
    const sample = fixture();
    const events = providerPauseProof(sample);
    const missingSupport = providerPauseBasisFromJournal(events.filter(event => event.event !== 'review_candidate_support_saved'), pausedReview)!;
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis: missingSupport, allowedOrigins: new Set([originReviewId]) }))
      .toThrow('Cache provider-pause journal');

    const interrupted = providerPauseProof(sample);
    interrupted[2] = { ...interrupted[2]!, detail: { ...interrupted[2]!.detail, outcome: 'interrupted' } };
    const interruptedBasis = providerPauseBasisFromJournal(interrupted, pausedReview)!;
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis: interruptedBasis, allowedOrigins: new Set([originReviewId]) }))
      .toThrow('Cache provider-pause journal');

    const mismatchedCandidate = providerPauseProof(sample);
    mismatchedCandidate[1] = { ...mismatchedCandidate[1]!, detail: { ...mismatchedCandidate[1]!.detail,
      candidates: [{ candidateId: 'different-candidate', disposition: 'supported' }], supportedCount: 1 } };
    const mismatchedBasis = providerPauseBasisFromJournal(mismatchedCandidate, pausedReview)!;
    expect(() => validateCachedBatch(sample.record, { ...sample.options, basis: mismatchedBasis, allowedOrigins: new Set([originReviewId]) }))
      .toThrow('Cache finding not journaled');
    expect(providerPauseBasisFromJournal(events, { ...pausedReview, status: 'failed' })).toBeNull();
    expect(providerPauseBasisFromJournal(events, { ...pausedReview, sourceManifestId: null })).toBeNull();
  });

  it('requires an explicit empty candidate proof before reusing a clean batch with no findings', () => {
    const sample = fixture();
    const events = providerPauseProof(sample);
    events[1] = { ...events[1]!, detail: { ...events[1]!.detail, candidates: [], supportedCount: 0 } };
    const basis = providerPauseBasisFromJournal(events, pausedReview)!;
    const emptyRecord = { ...sample.record, generation: { ...(sample.record.generation as Record<string, unknown>), findings: [] }, supportRecords: [] };
    expect(validateCachedBatch(emptyRecord, { ...sample.options, basis, allowedOrigins: new Set([originReviewId]) })).toMatchObject({ supportRecords: [] });
    const missing = providerPauseBasisFromJournal(events.filter(event => event.event !== 'review_candidate_support_saved'), pausedReview)!;
    expect(() => validateCachedBatch(emptyRecord, { ...sample.options, basis: missing, allowedOrigins: new Set([originReviewId]) }))
      .toThrow('Cache provider-pause journal');
  });

  it('rejects an invalid source citation or a mutated semantic-support reference', () => {
    const sample = fixture();
    const badCitation = structuredClone(sample.record);
    (badCitation.generation as { findings: Array<{ evidence: string }> }).findings[0]!.evidence = 'not in frozen source';
    expect(() => validateCachedBatch(badCitation, sample.options)).toThrow();

    const badSupport = structuredClone(sample.record);
    badSupport.supportRecords[0]!.references[0]!.evidence = 'not in frozen source';
    expect(() => validateCachedBatch(badSupport, sample.options)).toThrow('Cache support');
  });

  it('binds request identity to provider, policy, batch, prompt, schema, ordered packet, and authority inputs', () => {
    const sample = fixture();
    const request = { projectId, systemPrompt: 'system', prompt: 'ordered packet A then B', outputSchema: { type: 'object' } } as StaticModelRequest;
    const authority: CandidateSupportAuthority = { kind: 'requirement', id: 'req-1', title: 'Requirement', statement: 'must authorize',
      version: 'v1', secondaryVersion: null, reviewedVersionId: null, reviewedContentHash: null };
    const base = { request, providerFingerprint: 'f'.repeat(64), ownerId, lineageRootId: originReviewId, policyVersion: sample.record.policyVersion,
      batchId: sample.batch.id, artifacts: [sample.artifact], authorities: [authority] };
    const identity = batchRequestIdentity(base);
    const variants = [
      batchRequestIdentity({ ...base, providerFingerprint: 'e'.repeat(64) }),
      batchRequestIdentity({ ...base, lineageRootId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }),
      batchRequestIdentity({ ...base, policyVersion: 'review-policy-next' }),
      batchRequestIdentity({ ...base, batchId: `${sample.batch.id}-next` }),
      batchRequestIdentity({ ...base, request: { ...request, systemPrompt: 'system next' } }),
      batchRequestIdentity({ ...base, request: { ...request, prompt: 'ordered packet B then A' } }),
      batchRequestIdentity({ ...base, request: { ...request, outputSchema: { type: 'array' } } }),
      batchRequestIdentity({ ...base, artifacts: [{ ...sample.artifact, contentHash: 'd'.repeat(64) }] }),
      batchRequestIdentity({ ...base, authorities: [{ ...authority, version: 'v2' }] }),
    ];
    expect(new Set([identity, ...variants]).size).toBe(variants.length + 1);
  });

  it('rejects records from non-ancestor Reviews and mismatched request/provider identities', () => {
    const sample = fixture();
    expect(() => validateCachedBatch({ ...sample.record, originReviewId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }, sample.options)).toThrow('Cache identity');
    expect(() => validateCachedBatch({ ...sample.record, requestHash: 'b'.repeat(64) }, sample.options)).toThrow('Cache identity');
    expect(() => validateCachedBatch({ ...sample.record, providerFingerprint: 'e'.repeat(64) }, sample.options)).toThrow('Cache identity');
  });
});
