import crypto from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import { verifiedTextForReader } from '../../src/review/sourceText.js';
import { readPromptAnalysisMap } from '../fixtures/promptAnalysisMap.js';
import { describe, expect, it, vi } from 'vitest';
import type { Artifact } from '../../src/artifacts.js';
import { InMemoryStaticReviewRepository } from '../../src/review/repository.js';
import { createStaticReviewOrchestrator as createRawStaticReviewOrchestrator, ReviewLifecycleConflictError, STATIC_REVIEW_MODEL_POLICY_VERSION } from '../../src/review/orchestrator.js';
import { InMemoryReviewLeaseRepository, ReviewLeaseCoordinator } from '../../src/review/lease.js';
import { ModelProviderError } from '../../src/review/retry.js';
import { SourceIndexStopped } from '../../src/review/sourceIndexJobs.js';
import { resolveModelProviderChain } from '../../src/review/modelProviderResolver.js';
import { InMemoryGroundingRepository } from '../../src/review/grounding.js';
import { encryptSecret } from '../../src/tokenVault.js';
import type { StaticAnalysisModelProvider, StaticModelRequest } from '../../src/review/types.js';
import { candidateSupportResult, isCandidateSupportRequest } from '../fixtures/semanticSupport.js';
import { CodeReviewQueue } from '../../src/review/batchWorkers.js';
import { governanceInput, validateGovernance } from '../../src/review/artifactGovernance.js';
import { checkCodingStandards } from '../../src/review/codingStandardChecks.js';

function createStaticReviewOrchestrator(deps: Parameters<typeof createRawStaticReviewOrchestrator>[0]) {
  const wrap = (provider: StaticAnalysisModelProvider | undefined): StaticAnalysisModelProvider | undefined => provider && ({
    analyze: async request => isCandidateSupportRequest(request)
      ? { result: candidateSupportResult(request), settings: { provider: 'fixture', apiFormat: 'openai-compatible', model: 'offline' } }
      : request.stage === 'model_analysis:artifact_governance'
        ? { result: { categories: [] }, settings: { provider: 'fixture', apiFormat: 'openai-compatible', model: 'offline' } }
        : provider.analyze(request),
  });
  const resolver = deps.modelProviderResolver;
  return createRawStaticReviewOrchestrator({
    ...deps,
    modelProvider: wrap(deps.modelProvider),
    fallbackModelProvider: wrap(deps.fallbackModelProvider),
    ...(resolver ? { modelProviderResolver: async (...args: Parameters<NonNullable<typeof resolver>>) => {
      const chain = await resolver(...args);
      return { ...chain, primaryProvider: wrap(chain.primaryProvider)!, fallbackProvider: wrap(chain.fallbackProvider) };
    } } : {}),
  });
}

function completeFeatureAssessments(request: StaticModelRequest) {
  const map = readPromptAnalysisMap(request);
  return map.features.map((feature: any) => ({ featureId: feature.id, assessments: ['security', 'business', 'technical', 'personnel'].map(domain => ({
    domain, status: 'assessed', outcome: 'no_issue_identified', summary: 'The supplied local branch was assessed.', evidence: feature.entryPoints,
  })) }));
}

const artifact: Artifact = {
  id: 'artifact-1', projectId: 'project-1', type: 'source_code', source: 'repository',
  fileName: 'src/auth.ts', filePath: 'src/auth.ts', originalPath: null,
  contentHash: 'hash-1', createdAt: '2026-09-21T00:00:00.000Z',
};

function successfulModel(): StaticAnalysisModelProvider {
  return {
    analyze: async request => ({
      result: {
        featureAssessments: completeFeatureAssessments(request),
        findings: [{
          title: 'Missing authorization check', description: 'The handler does not verify ownership.',
          severity: 'high', category: 'security_concern', filePath: 'src/auth.ts', lineNumber: 1,
          evidence: 'The account handler checks the request before returning data.', recommendation: 'Validate membership before reading the resource.', confidence: 'high',
        }],
      },
      settings: { provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.5' },
    }),
  };
}

function baseDependencies(repository: InMemoryStaticReviewRepository) {
  return {
    repository,
    artifacts: async () => [artifact],
    readArtifactContent: async () => '// The account handler checks the request before returning data.\nexport function auth() { return true; }',
    deterministic: async () => ({
      findings: [{
        ruleId: 'sec-eval', filePath: 'src/auth.ts', lineNumber: 42, severity: 'high',
        category: 'security', message: 'eval() usage detected', evidence: 'eval(input)',
      }],
      persisted: false,
    }),
    modelProvider: successfulModel(),
  };
}

function parallelReviewDependencies(repository: InMemoryStaticReviewRepository) {
  return {
    ...baseDependencies(repository),
    codeReviewQueue: new CodeReviewQueue(), cacheOwnerId: 'owner-1', batchWorkerCount: 3 as const,
    deterministic: async () => [],
    readArtifactContent: async () => Array.from({ length: 24 }, (_, index) =>
      `export function operation${index}(value: number) { if (value < 0) return 0; return value + ${index}; }`).join('\n'),
  };
}

const emptyBatchResponseSettings = { provider: 'fixture', apiFormat: 'openai-compatible', model: 'offline' } as const;

function emptyBatchResponse(request: StaticModelRequest) {
  return { result: { featureAssessments: completeFeatureAssessments(request), findings: [] },
    settings: emptyBatchResponseSettings };
}

describe('Code Review artifact governance', () => {
  it('checks a frozen const rule without consulting the filesystem', () => {
    const methods = ['readdirSync', 'statSync', 'existsSync', 'readFileSync', 'realpathSync', 'lstatSync'] as const;
    const spies = methods.map(method => vi.spyOn(fs, method).mockImplementation(() => { throw new Error('disk access'); }));
    try {
      const findings = checkCodingStandards([
        { artifact, content: 'import { count } from "./unknown.js"; export function total() { let initial = count; return initial; }' },
        { artifact: { ...artifact, id: 'standards', type: 'coding_standard' as const, filePath: 'standards.md' },
          content: 'Use `const` for variables that are never reassigned.' },
      ]);
      expect(findings).toHaveLength(1);
      expect(spies.every(spy => spy.mock.calls.length === 0)).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('can establish missing standards with truncated code, but keeps missing document coverage unknown', () => {
    const result = { categories: [{ kind: 'standards', presence: 'missing', items: [] }] };
    const code = { artifact, content: '// project source\n'.repeat(600) };
    const document = { artifact: { ...artifact, id: 'design', type: 'design' as const, filePath: 'design.md' }, content: 'Checkout validates quantities.' };
    expect(validateGovernance(governanceInput([code, document]), result)).toMatchObject({
      scopeComplete: false, categories: expect.arrayContaining([expect.objectContaining({ kind: 'standards', presence: 'missing' })]),
    });
    expect(validateGovernance(governanceInput([code, { ...document, content: undefined }]), result)).toMatchObject({
      scopeComplete: false, categories: expect.arrayContaining([expect.objectContaining({ kind: 'standards', presence: 'unknown' })]),
    });
  });

  it.each([[false, false], [true, false], [true, true]])('reports standards with a document present=%s and legacy persistence=%s', async (hasStandards, persisted) => {
    const repository = new InMemoryStaticReviewRepository();
    const code = [
      'export function readQuantity(initial) {',
      '  let quantity = initial;',
      '  let attempts = 0;',
      '  const bump = () => { attempts++; };',
      '  bump();',
      '  return quantity + attempts;',
      '}',
    ].join('\n');
    const requirement = 'Checkout accepts whole quantities between 1 and 10.';
    const design = 'The checkout handler validates the quantity before storing the order.';
    const standard = 'Use `const` for variables that are never reassigned. Use `let` only when reassignment is necessary.';
    const documents = [
      { id: 'requirements', file: 'requirements.md', type: 'requirement' as const, content: requirement },
      { id: 'design', file: 'design.md', type: 'design' as const, content: design },
      ...(hasStandards ? [{ id: 'standards', file: 'coding-standards.md', type: 'coding_standard' as const, content: standard }] : []),
    ];
    const contents = new Map([[artifact.id, code], ...documents.map(doc => [doc.id, doc.content] as const)]);
    const artifacts = [artifact, ...documents.map(doc => ({ ...artifact, id: doc.id, filePath: doc.file, fileName: doc.file,
      type: doc.type, source: 'documents' as const, contentHash: `hash-${doc.id}` }))];
    const orchestrator = createRawStaticReviewOrchestrator({
      ...baseDependencies(repository),
      artifacts: async () => artifacts,
      readArtifactContent: async item => contents.get(item.id)!,
      deterministic: async () => ({ persisted, findings: [] }),
      modelProvider: { analyze: async request => request.stage === 'model_analysis:artifact_governance'
        ? { settings: emptyBatchResponseSettings, result: { categories: [
          { kind: 'standards', presence: hasStandards ? 'provided' : 'missing', quality: hasStandards ? 'clear' : 'unchecked',
            items: hasStandards ? [{ document: { artifactId: 'standards', line: 1, excerpt: standard }, code: null, verdict: 'unchecked' }] : [] },
          { kind: 'design', presence: 'provided', quality: 'clear',
            items: [{ document: { artifactId: 'design', line: 1, excerpt: design }, code: null, verdict: 'unchecked' }] },
        ] } }
        : emptyBatchResponse(request) },
    });
    vi.stubEnv('CENTINEL_AI_ASSESSMENT_PAUSED', '0');
    vi.stubEnv('CENTINEL_AI_ASSESSMENT_PROJECT_ALLOWLIST', artifact.projectId);
    try {
      const run = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts });
      expect(await run.completion).toMatchObject({ modelStatus: 'succeeded' });
      const findings = await repository.listReviewFindings(run.review.id);
      expect(findings).toHaveLength(hasStandards ? 1 : 0);
      if (hasStandards) expect(findings[0]).toMatchObject({
        ruleId: 'coding-standard-prefer-const', source: 'deterministic', lineNumber: 2, evidence: 'let quantity = initial;',
        sourceVersion: artifact.contentHash, relatedLocations: [{ artifactId: 'standards', sourceVersion: 'hash-standards', lineNumber: 1, evidence: standard }],
      });
      expect(await repository.getEvidenceSufficiency(run.review.id)).toMatchObject({ governance: { categories: [
        { kind: 'standards', presence: hasStandards ? 'provided' : 'missing' }, { kind: 'design', presence: 'provided' },
      ] } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['defective', 'clean'] as const)('saves document findings and requirement candidates for the %s checkout', async profile => {
    const defective = profile === 'defective';
    const repository = new InMemoryStaticReviewRepository();
    const grounding = new InMemoryGroundingRepository();
    const fixtureRoot = new URL('../../../examples/artifact-governance/', import.meta.url);
    async function source(filePath: string, type: Artifact['type']) {
      const content = (await readFile(new URL(filePath, fixtureRoot), 'utf8')).replace(/\r\n/g, '\n');
      const fileName = filePath.split('/').at(-1)!;
      return {
        artifact: { ...artifact, id: fileName, fileName, filePath: fileName, type,
          source: type === 'source_code' ? 'repository' as const : 'documents' as const,
          contentHash: crypto.createHash('sha256').update(content).digest('hex') },
        content,
        line: (number: number) => content.split('\n')[number - 1],
      };
    }
    const [code, requirements, design, standards, notes] = await Promise.all([
      source('checkout.js', 'source_code'),
      source(`${profile}/requirements.md`, 'requirement'),
      source(`${profile}/design.md`, 'design'),
      source(`${profile}/coding-standards.md`, 'coding_standard'),
      defective ? undefined : source('clean/release-notes.md', 'other'),
    ]);
    const selected = [code, requirements, design, standards, ...(notes ? [notes] : [])];
    const artifacts = selected.map(entry => entry.artifact);
    type FixtureSource = typeof requirements;
    const locator = (document: FixtureSource, lineNumber: number) => ({
      filePath: document.artifact.filePath, lineNumber, evidence: document.line(lineNumber),
    });
    const governanceRef = (document: FixtureSource, line: number) => ({
      artifactId: document.artifact.id, line, excerpt: document.line(line),
    });
    const finding = (title: string, document: FixtureSource, line: number, description: string, relatedLocations = [] as ReturnType<typeof locator>[]) => ({
      title, ...locator(document, line), description, relatedLocations,
      category: 'document', severity: 'medium', confidence: 'high',
      recommendation: 'Specify a single verifiable obligation.',
    });
    const findings = defective ? [
      finding('Conflicting checkout quantity limits', requirements, 5,
        'The requirement caps quantity at 10 while the design accepts up to 12.', [locator(design, 4)]),
      finding('Undefined checkout retry timing', requirements, 14,
        'Soon gives no deadline for when a shopper can retry after a timeout.'),
      finding('Conflicting JavaScript quote rules', standards, 3,
        'The same string literals must use both single and double quotes.', [locator(standards, 4)]),
    ] : [];
    const candidate = (line: number) => ({
      statement: requirements.line(line).slice(2),
      sourceLocator: { excerpt: requirements.line(line).slice(2) },
    });
    const requirementDetectionProvider = { analyze: vi.fn(async (request: StaticModelRequest) => ({
      result: request.prompt.startsWith('Artifact: requirements.md\n')
        ? { requirements: [candidate(5), candidate(10), ...(defective ? [candidate(14)] : [])],
          acceptanceCriteria: [candidate(6)] }
        : { requirements: [] },
      settings: emptyBatchResponseSettings,
    })) };
    const orchestrator = createRawStaticReviewOrchestrator({
      repository, groundingRepository: grounding, requirementDetectionProvider,
      artifacts: async () => artifacts,
      readArtifactContent: async item => selected.find(entry => entry.artifact.id === item.id)!.content,
      deterministic: async () => [],
      modelProvider: { analyze: async request => {
        const settings = emptyBatchResponseSettings;
        if (request.stage === 'model_analysis:artifact_governance') {
          return { settings, result: { categories: [
            { kind: 'standards', presence: 'provided', quality: defective ? 'unclear' : 'clear',
              items: [{ document: governanceRef(standards, 3), code: defective ? null : governanceRef(code, 3),
                verdict: defective ? 'unchecked' : 'conforms' }] },
            { kind: 'design', presence: 'provided', quality: defective ? 'unclear' : 'clear',
              items: [{ document: governanceRef(design, 4), code: defective ? null : governanceRef(code, 2),
                verdict: defective ? 'unchecked' : 'conforms' }] },
          ] } };
        }
        if (isCandidateSupportRequest(request)) return { settings, result: candidateSupportResult(request) };
        const empty = emptyBatchResponse(request);
        return request.systemPrompt.includes('each supported defect as category document')
          ? { settings, result: { ...empty.result, findings } }
          : empty;
      } },
    });

    vi.stubEnv('CENTINEL_AI_ASSESSMENT_PAUSED', '0');
    vi.stubEnv('CENTINEL_AI_ASSESSMENT_PROJECT_ALLOWLIST', artifact.projectId);
    try {
      const run = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts });
      expect(await run.completion).toMatchObject({ modelStatus: 'succeeded', modelFindingCount: findings.length });
      const saved = await repository.listReviewFindings(run.review.id);
      expect(saved).toHaveLength(findings.length);
      for (const expected of findings) {
        const { title, filePath, lineNumber, evidence, relatedLocations } = expected;
        expect(saved).toContainEqual(expect.objectContaining({
          title, category: 'document', filePath, lineNumber, evidence,
          ...(relatedLocations.length ? {
            relatedLocations: expect.arrayContaining(relatedLocations.map(location => expect.objectContaining(location))),
          } : {}),
        }));
      }
      expect(await repository.getEvidenceSufficiency(run.review.id)).toMatchObject({ governance: {
        categories: ['standards', 'design'].map(kind => ({
          kind, presence: 'provided', items: [{ verdict: defective ? 'unchecked' : 'conforms' }],
        })),
      } });

      const candidates = await grounding.listRequirementCandidates(artifact.projectId);
      const expectedCandidates = [
        { line: 5, section: 'Quantity', kind: 'requirement' },
        { line: 6, section: 'Quantity', kind: 'acceptance_criterion' },
        { line: 10, section: 'Price', kind: 'requirement' },
        ...(defective ? [{ line: 14, section: 'Recovery', kind: 'requirement' }] : []),
      ];
      expect(candidates).toHaveLength(expectedCandidates.length);
      for (const { line, section, kind } of expectedCandidates) {
        expect(candidates).toContainEqual(expect.objectContaining({
          kind, statement: candidate(line).statement, status: 'pending_confirmation',
          sourceVersion: requirements.artifact.contentHash,
          sourceLocator: { artifactId: requirements.artifact.id, filePath: requirements.artifact.filePath,
            lineStart: line, lineEnd: line, section, excerpt: candidate(line).statement },
        }));
      }
      expect(await grounding.listConfirmedRequirements(artifact.projectId)).toEqual([]);
      expect(requirementDetectionProvider.analyze).toHaveBeenCalledTimes(notes ? 2 : 1);
      if (notes) {
        expect(await grounding.listRequirementDetectionReceipts(artifact.projectId))
          .toContain(`${notes.artifact.id}:${notes.artifact.contentHash}`);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('Parallel Code Review execution', () => {
  it('refills the same worker slots after the first round and reviews governance alongside code', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const standard = { ...artifact, id: 'standard', type: 'coding_standard' as const,
      source: 'documents' as const, fileName: 'coding-standards.md', filePath: 'docs/coding-standards.md' };
    const design = { ...standard, id: 'design', type: 'design' as const, fileName: 'design.md', filePath: 'docs/design.md' };
    const selected = [artifact, standard, design];
    const standardText = 'Use only single quotes.\nUse only double quotes.';
    const designText = 'The order service returns the original order number.';
    const deps = parallelReviewDependencies(repository);
    const settings = emptyBatchResponseSettings;
    const calls: Array<{ request: StaticModelRequest; finish: () => void }> = [];
    const orchestrator = createRawStaticReviewOrchestrator({ ...deps, artifacts: async () => selected,
      readArtifactContent: async item => item.id === standard.id ? standardText : item.id === design.id ? designText
        : (await deps.readArtifactContent()).split('\n').slice(0, 6).join('\n'),
      modelProvider: { analyze: async request => {
        if (isCandidateSupportRequest(request)) return { settings, result: candidateSupportResult(request) };
        await new Promise<void>(finish => { calls.push({ request, finish }); });
        if (request.stage === 'model_analysis:artifact_governance') return { settings, result: { categories: [
          { kind: 'standards', presence: 'provided', quality: 'unclear', items: [{ document: { artifactId: standard.id, line: 1, excerpt: 'Use only single quotes.' }, code: null, verdict: 'unchecked' }] },
          { kind: 'design', presence: 'provided', quality: 'clear', items: [{ document: { artifactId: design.id, line: 1, excerpt: designText }, code: null, verdict: 'unchecked' }] },
        ] } };
        const response = emptyBatchResponse(request);
        if (request.systemPrompt.includes('each supported defect as category document')) {
          return { ...response, result: { ...response.result, findings: [{ title: 'Conflicting quote rules', description: 'Both quote styles are mandatory.',
            severity: 'medium', category: 'maintainability', filePath: standard.filePath, lineNumber: 1, evidence: standardText,
            recommendation: 'Choose one quote style.', confidence: 'high' }] } };
        }
        return response;
      } },
    });
    const review = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: selected });
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    const firstRound = [...calls];
    const governance = firstRound.find(call => call.request.stage === 'model_analysis:artifact_governance');
    expect(governance?.request.reviewWorker).toBe(3);
    for (const call of firstRound) call.finish();
    await vi.waitFor(() => expect(calls).toHaveLength(6));
    expect(calls.slice(3).map(call => call.request.reviewWorker).sort()).toEqual([1, 2, 3]);
    for (const call of calls.slice(3)) call.finish();
    await vi.waitFor(() => expect(calls).toHaveLength(9));
    for (const call of calls.slice(6)) call.finish();
    expect(await review.completion).toMatchObject({ modelStatus: 'succeeded', modelFindingCount: 1 });
    expect(repository.audits).toContainEqual(expect.objectContaining({ event: 'review_live_finding_titles', detail: expect.objectContaining({
      issues: expect.arrayContaining([expect.objectContaining({ title: 'Conflicting quote rules', category: 'document' })]),
    }) }));
    expect(repository.audits).toContainEqual(expect.objectContaining({ event: 'review_assessment_batch_finished', detail: expect.objectContaining({
      batchId: 'model_analysis:artifact_governance', worker: 3, outcome: 'unverified',
    }) }));
  });

  it('shares three workers across batches and queues another project until the whole review finishes', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const startedRequests: StaticModelRequest[] = [];
    const release: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const orchestrator = createRawStaticReviewOrchestrator({ ...parallelReviewDependencies(repository), modelProvider: {
      analyze: async request => {
        startedRequests.push(request);
        active++;
        peak = Math.max(peak, active);
        if (startedRequests.length <= 3) await new Promise<void>(resolve => { release.push(resolve); });
        active--;
        return emptyBatchResponse(request);
      },
    } });
    const first = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [artifact] });
    await vi.waitFor(() => expect(release).toHaveLength(3));
    const other = { ...artifact, id: 'artifact-2', projectId: 'project-2' };
    const second = await orchestrator.start({ projectId: other.projectId, reviewType: 'code_review', artifacts: [other] });
    expect(await repository.getReview(second.review.id)).toMatchObject({ status: 'queued' });
    expect(startedRequests.map(request => request.reviewWorker).sort()).toEqual([1, 2, 3]);
    release[2]();
    await vi.waitFor(() => expect(startedRequests.length).toBeGreaterThan(3));
    expect(startedRequests.every(request => request.reviewId === first.review.id)).toBe(true);
    release[1]();
    release[0]();
    expect(await first.completion).toMatchObject({ modelStatus: 'succeeded' });
    expect(await second.completion).toMatchObject({ modelStatus: 'succeeded' });
    expect(peak).toBe(3);
    const completion = repository.audits.find(event => event.reviewId === first.review.id && event.event === 'review_source_batches_finished');
    const finished = repository.audits.filter(event => event.reviewId === first.review.id && event.event === 'review_assessment_batch_finished');
    expect(finished).toHaveLength(Number(completion?.detail?.plannedBatches));
    expect(finished.every(event => event.detail?.outcome === 'verified')).toBe(true);
  });

  it('assigns independent conflicts to free workers during final evidence verification', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const deps = parallelReviewDependencies(repository);
    const code = await deps.readArtifactContent();
    const observations = ['Silent negative-input handling', 'Unexpected integer offset', 'Missing upper bound'].map((title, index) => ({
      title, description: title, issueType: ['silent_fallback', 'integer_offset', 'upper_bound'][index],
      severity: 'medium', category: 'behavior', filePath: artifact.filePath, lineNumber: index + 1,
      evidence: code.split('\n')[index], recommendation: 'Document the expected input and output.', confidence: 'high',
    }));
    const sweeps = new Set<string>();
    const conflicts = new Map<number, () => void>();
    const orchestrator = createRawStaticReviewOrchestrator({ ...deps, modelProvider: { analyze: async request => {
      const settings = emptyBatchResponseSettings;
      if (isCandidateSupportRequest(request)) {
        if (request.stage?.startsWith('model_analysis:resolve_conflict:')) {
          await new Promise<void>(finish => { conflicts.set(request.reviewWorker!, finish); });
        }
        return { settings, result: candidateSupportResult(request, { disposition: sweeps.has(request.stage!) ? 'contradicted' : 'supported' }) };
      }
      const response = emptyBatchResponse(request);
      if (!response.result.featureAssessments.length) sweeps.add(request.stage!);
      const findings = observations.filter(observation => request.prompt.includes(observation.evidence));
      return { ...response, result: { ...response.result, findings } };
    } } });
    const review = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [artifact] });
    await vi.waitFor(() => expect([...conflicts.keys()].sort()).toEqual([1, 2, 3]));
    for (const finish of conflicts.values()) finish();
    expect(await review.completion).toMatchObject({ status: 'pending_approval', modelFindingCount: 3 });
  });

  it('drains sent requests after a capacity pause and records unfinished coverage without sending new work', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const requests: StaticModelRequest[] = [];
    const release: Array<() => void> = [];
    const orchestrator = createRawStaticReviewOrchestrator({ ...parallelReviewDependencies(repository), modelProvider: {
      analyze: async request => {
        requests.push(request);
        await new Promise<void>(resolve => { release.push(resolve); });
        if (request.reviewWorker === 2) throw new ModelProviderError('Quota paused', { code: 'quota_exhausted' });
        return emptyBatchResponse(request);
      },
    } });
    const review = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [artifact] });
    await vi.waitFor(() => expect(release).toHaveLength(3));
    release[requests.findIndex(request => request.reviewWorker === 2)]();
    await vi.waitFor(() => expect(repository.audits.some(event => event.event === 'review_assessment_batch_finished'
      && event.detail?.outcome === 'interrupted')).toBe(true));
    for (const finish of release) finish();
    expect(await review.completion).toMatchObject({ status: 'blocked', modelStatus: 'partial', progress: {
      stage: 'provider_paused', pauseCode: 'quota_exhausted', coverage: 'partial',
      unverifiedParts: [expect.objectContaining({ reason: 'provider_paused' })],
    } });
    expect(requests).toHaveLength(3);
    const finished = repository.audits.filter(event => event.event === 'review_assessment_batch_finished');
    expect(finished.map(event => event.detail?.outcome).sort()).toEqual(['interrupted', 'verified', 'verified']);
  });
});

describe('Provider capacity lifecycle', () => {
  it('waits for source indexing and uses frozen sources when the native index cannot finish', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const context = vi.fn();
    const deps = baseDependencies(repository);
    const deterministic = vi.fn(deps.deterministic);
    let markIndexStarted!: () => void;
    let finishIndex!: () => void;
    const indexingStarted = new Promise<void>(resolve => { markIndexStarted = resolve; });
    const indexing = new Promise<void>(resolve => { finishIndex = resolve; });
    const orchestrator = createStaticReviewOrchestrator({ ...deps, context, deterministic, index: async () => {
      markIndexStarted();
      await indexing;
      throw new SourceIndexStopped('native_index_unavailable');
    } });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact] });
    await indexingStarted;
    expect(await repository.getReview(started.review.id)).toMatchObject({ status: 'running', progress: { stage: 'indexing_context' } });
    expect(deterministic).not.toHaveBeenCalled();
    finishIndex();
    expect(await started.completion).toMatchObject({ status: 'pending_approval' });
    expect(context).not.toHaveBeenCalled();
    expect(deterministic).toHaveBeenCalledOnce();
  });

  it('pauses after transient model retries and permits an explicit saved-source linked retry', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>(async () => {
      throw new ModelProviderError('temporary upstream failure', { statusCode: 503, responseReceived: false });
    });
    const sleep = vi.fn();
    const correlate = vi.spyOn(repository, 'saveFindingCorrelations');
    const frozenArtifact = { ...artifact, versionId: 'original-version' };
    const currentArtifacts = vi.fn(async (): Promise<Artifact[]> => []);
    const deps = baseDependencies(repository);
    const readArtifactContent = vi.fn(async (selected: Artifact) => {
      expect(selected).toEqual(frozenArtifact);
      return deps.readArtifactContent();
    });
    const groundingRepository = new InMemoryGroundingRepository();
    const listConfirmedRequirements = vi.spyOn(groundingRepository, 'listConfirmedRequirements').mockResolvedValue([{
      id: 'original-requirement', projectId: artifact.projectId, title: 'Check account ownership',
      description: 'Verify ownership before returning data.', category: 'functional', priority: 'high',
      sourceCandidateId: null, sourceLocator: null, sourceVersion: null, confidence: null, createdAt: artifact.createdAt,
    }]);
    const orchestrator = createStaticReviewOrchestrator({ ...deps, artifacts: currentArtifacts, readArtifactContent, groundingRepository, modelProvider: { analyze },
      allowDeterministicOnly: true, retry: { sleep } });
    const started = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [frozenArtifact],
      scope: { artifactIds: [frozenArtifact.id] }, idempotencyKey: 'transient-provider-pause' });
    const paused = await started.completion;
    expect(paused).toMatchObject({ status: 'blocked', modelStatus: 'partial', progress: { stage: 'provider_paused', pauseCode: 'provider_unavailable' } });
    expect(analyze).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(repository.findings).toHaveLength(1);
    expect(correlate).not.toHaveBeenCalled();
    expect(paused.progress?.completedStages).not.toContain('model_analysis');
    expect(paused.failureReason).not.toMatch(/exhausted.*quota/i);
    listConfirmedRequirements.mockResolvedValue([]);
    readArtifactContent.mockClear();
    analyze.mockImplementation(successfulModel().analyze);
    const resumed = await orchestrator.retry({ reviewId: paused.id, refreshSourceManifest: false, resumeProviderPause: true,
      idempotencyKey: 'manual-after-access-restored' });
    expect(await resumed.completion).toMatchObject({ status: 'pending_approval', sourceManifestId: paused.sourceManifestId,
      lineage: { parentReviewId: paused.id, reusedSourceManifest: true } });
    expect(currentArtifacts).not.toHaveBeenCalled();
    expect(readArtifactContent).toHaveBeenCalledWith(frozenArtifact, expect.any(AbortSignal));
    expect(listConfirmedRequirements).toHaveBeenCalledOnce();
    expect((await repository.getTraceabilitySnapshot(resumed.review.id))?.metadata?.grounding?.confirmedRequirements)
      .toMatchObject([{ id: 'original-requirement', title: 'Check account ownership' }]);
    expect((await repository.getReview(paused.id))?.status).toBe('blocked');
  });
  it('pauses an unknown Codex turn failure without replaying its potentially consumed request', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>(async () => {
      throw new ModelProviderError('Codex could not complete this operation.', { code: 'codex_turn_failed', retryable: false, responseReceived: true });
    });
    const sleep = vi.fn();
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), modelProvider: { analyze }, allowDeterministicOnly: true, retry: { sleep } });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'unknown-codex-pause' });
    expect(await started.completion).toMatchObject({ status: 'blocked', progress: { stage: 'provider_paused', pauseCode: 'provider_unavailable' } });
    expect(analyze).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });
  it('rejects a truncated operation inventory before indexing or provider work', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn();
    const deterministic = vi.fn();
    const analyze = vi.fn();
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index, deterministic,
      modelProvider: { analyze }, readArtifactContent: async () => Array.from({ length: 2049 },
        (_, i) => `export function operation${i}() { return ${i}; }`).join('\n') });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'inventory-preflight' });
    expect((await started.completion).status).toBe('blocked');
    expect(index).not.toHaveBeenCalled();
    expect(deterministic).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.gaps).toContainEqual(expect.objectContaining({
      code: 'source_analysis_inventory_incomplete', severity: 'blocking',
      detail: expect.stringContaining('1 operation or text units were omitted'),
    }));
  });
  it('rejects oversized unreadable markup before paid indexing', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn();
    const analyze = vi.fn();
    const css = { ...artifact, fileName: 'styles.css', filePath: 'src/styles.css' };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index,
      modelProvider: { analyze }, readArtifactContent: async () => `\u0000${'x'.repeat(65000)}` });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [css], idempotencyKey: 'context-preflight' });
    expect((await started.completion).status).toBe('blocked');
    expect(index).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect((await repository.getEvidenceSufficiency(started.review.id))?.gaps).toContainEqual(expect.objectContaining({ code: 'source_analysis_context_limit' }));
  });
  it('renders exact partial-line provenance in independent configuration sweeps', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const requests: StaticModelRequest[] = [];
    const css = { ...artifact, fileName: 'styles.css', filePath: 'src/styles.css' };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), deterministic: async () => ({ findings: [], persisted: false }),
      readArtifactContent: async () => '.a{color:red}'.repeat(7000), modelProvider: { analyze: async request => {
        requests.push(request);
        return { result: { featureAssessments: [], findings: [] }, settings: { provider: 'fixture', apiFormat: 'openai-compatible', model: 'offline' } };
      } } });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [css], idempotencyKey: 'configuration-window-render' });
    expect((await started.completion).status).toBe('pending_approval');
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.every(request => request.prompt.includes('lineWindow={') && request.prompt.includes('[partial line; UTF-16 code-unit offsets'))).toBe(true);
    const plan = repository.audits.find(event => event.event === 'review_batches_planned');
    expect(JSON.stringify(plan?.detail)).toContain('"offsetUnit":"utf16_code_units"');
  });
  it('rejects an unresolved local callback before paid indexing', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn();
    const analyze = vi.fn();
    const jsx = { ...artifact, fileName: 'Screen.tsx', filePath: 'src/Screen.tsx' };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index,
      modelProvider: { analyze }, readArtifactContent: async () => 'export function Screen() { return <button onClick={missingLocalHandler}>Save</button>; }' });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [jsx], idempotencyKey: 'unresolved-callback-preflight' });
    expect((await started.completion).status).toBe('blocked');
    expect(index).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect((await repository.getEvidenceSufficiency(started.review.id))?.gaps).toContainEqual(expect.objectContaining({ code: 'source_analysis_unresolved',
      references: [expect.objectContaining({ artifactId: artifact.id, filePath: jsx.filePath, lineNumber: 1, sourceVersion: artifact.contentHash, relation: 'code' })] }));
  });
  it('prepares bounded text assessment when an intact syntax inventory exceeds the request budget', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn();
    const context = vi.fn();
    const analyze = vi.fn(async () => { throw new ModelProviderError('offline fixture stop', { code: 'credits_exhausted' }); });
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index, context,
      modelProvider: { analyze }, readArtifactContent: async () => Array.from({ length: 2048 },
        (_, i) => `export function operation${i}() { return ${i}; }`).join('\n') });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'batch-budget-preflight' });
    expect((await started.completion).status).toBe('blocked');
    expect(index).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
    expect(analyze).toHaveBeenCalledOnce();
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.gaps.some(gap => gap.code === 'source_analysis_context_limit')).toBe(false);
    expect(assessment?.gaps.some(gap => gap.code === 'source_analysis_inventory_incomplete')).toBe(false);
    expect(repository.audits.some(event => event.event === 'review_analysis_map_saved' && event.stage === 'freezing_sources')).toBe(true);
    expect(repository.audits.find(event => event.event === 'review_syntax_map_saved')?.detail?.analysisMap).toMatchObject({ features: expect.any(Array), coverage: { featureInventoryTruncated: false } });
    const active = repository.audits.filter(event => event.event === 'review_analysis_map_saved').at(-1)?.detail?.analysisMap;
    expect(active).toMatchObject({ coverage: { assessmentMode: 'plain_text_context_fallback', syntaxFeatureCount: 2048 } });
  });
  it('does not mislabel readable stale evidence as an unsupported language', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn(async () => { throw new Error('fixture stop'); });
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index,
      evidenceSourceState: async () => ({ state: 'stale' as const, detail: 'Remote revision needs checking.' }) });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'readable-stale-preflight' });
    await started.completion;
    expect(index).toHaveBeenCalledOnce();
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.gaps.some(gap => gap.code === 'source_stale')).toBe(true);
    expect(assessment?.gaps.some(gap => gap.code.startsWith('source_analysis_'))).toBe(false);
  });
  it.each(['assets.py', 'contract.sol'])('assesses unsupported %s as plain text without executable absence proof', async fileName => {
    const repository = new InMemoryStaticReviewRepository();
    const pythonText = fileName.endsWith('.sol')
      ? 'pragma solidity ^0.8.0;\ncontract Cargo { uint public value; function set(uint next) public { value = next; } }\n'
      : 'def asset_name(value):\n    return str(value).strip()\n';
    const python: Artifact = { ...artifact, id: 'python', fileName, filePath: `tools/${fileName}`, versionId: 'v-python',
      contentHash: crypto.createHash('sha256').update(pythonText).digest('hex') };
    const index = vi.fn(async () => undefined); const deterministic = vi.fn(async () => []);
    const analyze = vi.fn(async (request: StaticModelRequest) => ({ result: { findings: [], featureAssessments: completeFeatureAssessments(request) },
      settings: { provider: 'custom', apiFormat: 'openai-compatible', model: 'offline' } }));
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), index, deterministic,
      readArtifactContent: async () => pythonText, modelProvider: { analyze } });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [python], idempotencyKey: 'unsupported-python-preflight' });
    const finished = await started.completion;
    expect(finished).toMatchObject({ status: 'pending_approval', modelStatus: 'succeeded' });
    expect(finished.summary).toContain('plain-text logic');
    expect(index).toHaveBeenCalledOnce(); expect(deterministic).toHaveBeenCalledOnce(); expect(analyze).toHaveBeenCalled();
    expect(analyze.mock.calls.some(([request]) => pythonText.trim().split('\n').every(line => request.prompt.includes(line)) && request.systemPrompt.includes('plain_text_logic'))).toBe(true);
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.gaps.some(gap => gap.code === 'source_analysis_unsupported')).toBe(false);
    expect(repository.audits.find(event => event.event === 'review_assessment_validated')?.detail?.assessedArtifactIds).toEqual([]);
  });
  it('verifies binary PDF originals before extraction and reaches indexing with exact text', async () => {
    const bytes = await new Promise<Buffer>(resolve => { const doc = new PDFDocument(); const chunks: Buffer[] = []; doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.text('CargoChain business requirement'); doc.end(); });
    const source = Buffer.from('export function auth() { return true; }');
    const code = { ...artifact, versionId: 'v-code', contentHash: crypto.createHash('sha256').update(source).digest('hex') };
    const pdf: Artifact = { ...artifact, id: 'pdf', fileName: 'requirements.pdf', filePath: 'requirements.pdf', type: 'requirement', versionId: 'v-pdf', contentHash: crypto.createHash('sha256').update(bytes).digest('hex') };
    const repository = new InMemoryStaticReviewRepository();
    const index = vi.fn(async (_project, _artifacts, _signal, _review, reader) => {
      expect(await reader(pdf)).toContain('CargoChain business requirement');
      expect(verifiedTextForReader(reader, pdf)?.text).toContain('CargoChain business requirement');
      throw new ModelProviderError('Stop fixture before paid work', { code: 'credits_exhausted' });
    });
    let pdfReads = 0;
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), readArtifactBytes: async item => {
      if (item.id !== 'pdf') return source;
      if (++pdfReads === 1) throw new DOMException('Source read deadline exceeded', 'TimeoutError');
      return bytes;
    }, index });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [code, pdf], idempotencyKey: 'pdf-original-byte-hash' });
    expect(await started.completion).toMatchObject({ status: 'blocked', progress: { stage: 'provider_paused' } });
    expect(index).toHaveBeenCalledOnce();
    const pdfReadAttempts = repository.audits.filter(event => event.event === 'harness_step_started'
      && event.detail?.step === 'read_source' && (event.detail.input as { artifactId?: string })?.artifactId === pdf.id);
    expect(pdfReadAttempts.map(event => (event.detail?.input as { attempt: number }).attempt)).toEqual([1, 2]);
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.gaps.some(gap => gap.code === 'pdf_visual_content_unverified')).toBe(true);
    expect(assessment?.gaps.some(gap => gap.code === 'source_inaccessible')).toBe(false);
  });

  it.each([true, false, 'rejected'] as const)('uses the queued Review provider for PDF visuals and retains honest coverage (%s)', async readable => {
    const bytes = await new Promise<Buffer>(resolve => {
      const doc = new PDFDocument(); const chunks: Buffer[] = [];
      doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.rect(40, 40, 120, 80).fill('#155dcc').text('Embedded PDF fallback evidence');
      doc.addPage().rect(40, 40, 80, 120).fill('#ea931a');
      doc.end();
    });
    const pdf: Artifact = { ...artifact, id: 'diagram', fileName: 'diagram.pdf', filePath: 'diagram.pdf', type: 'design',
      versionId: 'pdf-version', contentHash: crypto.createHash('sha256').update(bytes).digest('hex') };
    const source = Buffer.from('export function getStatus() { return "ready"; }');
    const code = { ...artifact, versionId: 'v-code', contentHash: crypto.createHash('sha256').update(source).digest('hex') };
    const repository = new InMemoryStaticReviewRepository();
    const settings = { provider: 'custom', apiFormat: 'openai-compatible', model: 'multimodal-fixture' } as const;
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>(async request => {
      if (request.imagePaths?.length !== 2) throw new Error('Expected two PDF page images');
      for (const file of request.imagePaths) expect((await readFile(file)).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      if (readable === 'rejected') throw new ModelProviderError('Unsupported image content', { code: 'http_400', retryable: false });
      return { settings, result: { pages: [
        { page: 1, readable: true, summary: 'A wide blue block.' },
        { page: 2, readable, summary: readable ? 'A tall orange block.' : '' },
      ] } };
    });
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), codeReviewQueue: new CodeReviewQueue(), cacheOwnerId: 'owner-1',
      readArtifactBytes: async selected => selected.id === pdf.id ? bytes : source,
      deterministic: async () => [],
      modelProvider: { analyze: async request => {
        if (request.imagePaths) return analyze(request);
        return { settings, result: { findings: [], featureAssessments: completeFeatureAssessments(request) } };
      } },
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [code, pdf], idempotencyKey: 'visual-pages' });
    expect(await started.completion).toMatchObject({ status: 'pending_approval' });
    expect(analyze).toHaveBeenCalledOnce();
    const assessment = await repository.getEvidenceSufficiency(started.review.id);
    expect(assessment?.pdfVisualCoverage?.[0]).toMatchObject({ sourceVersion: pdf.contentHash, totalPages: 2, pages: expect.any(Array) });
    const pagesAssessed = readable === 'rejected' ? 0 : readable ? 2 : 1;
    expect(assessment?.pdfVisualCoverage?.[0].pages).toHaveLength(pagesAssessed);
    expect(assessment?.gaps.some(gap => gap.code === 'pdf_visual_content_unverified')).toBe(readable !== true);
    expect(repository.audits.find(event => event.event === 'review_pdf_pages_assessed')?.detail).toEqual({ artifactId: 'diagram', totalPages: 2, pagesAssessed });
  });

  it('also stops at source indexing before deterministic checks or model analysis', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const deterministic = vi.fn();
    const analyze = vi.fn();
    const index = vi.fn(async () => { throw new ModelProviderError('Paused provider', { code: 'credits_exhausted', retryable: false }); });
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), deterministic, modelProvider: { analyze }, index });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'index-capacity-stop' });
    expect(await started.completion).toMatchObject({ status: 'blocked', progress: { stage: 'provider_paused', pauseCode: 'credits_exhausted' } });
    expect(index).toHaveBeenCalledOnce();
    expect(deterministic).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });
  it.each(['rate_limited', 'quota_exhausted', 'credits_exhausted', 'billing_required'])('stops %s before completion/approval even when deterministic-only completion is permitted', async code => {
    const repository = new InMemoryStaticReviewRepository();
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>(async () => { throw new ModelProviderError('private provider payload', { code, retryable: true }); });
    const sleep = vi.fn();
    const correlate = vi.spyOn(repository, 'saveFindingCorrelations');
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), modelProvider: { analyze }, allowDeterministicOnly: true, retry: { sleep } });
    const start = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'capacity-' + code });
    const result = await start.completion;
    expect(result.status).toBe('blocked');
    expect(result.progress).toMatchObject({ stage: 'provider_paused', pauseCode: code });
    expect(result.progress?.completedStages).toContain('deterministic_analysis');
    expect(result.progress?.completedStages).not.toContain('model_analysis');
    expect(result.modelStatus).toBe('partial');
    expect(result.failureReason).toContain('Paused:');
    expect(JSON.stringify(result)).not.toContain('private provider');
    expect(repository.findings).toHaveLength(1);
    expect(result.deterministicFindingCount).toBe(1);
    expect(analyze).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(correlate).not.toHaveBeenCalled();
    await expect(orchestrator.resumeQueuedReview(result.id)).rejects.toThrow('cannot resume');

    analyze.mockImplementation(successfulModel().analyze);
    const resumed = await orchestrator.retry({ reviewId: result.id, artifacts: [artifact], idempotencyKey: 'manual-' + code });
    expect((await resumed.completion).status).toBe('pending_approval');
    expect((await repository.getReview(result.id))?.status).toBe('blocked');
  });
});

async function createComparisonParent(repository: InMemoryStaticReviewRepository, overrides: {
  id?: string;
  projectId?: string;
  status?: 'running' | 'pending_approval' | 'completed' | 'approved' | 'changes_requested';
  modelStatus?: 'succeeded' | 'partial' | 'failed';
  progressStage?: string;
} = {}) {
  const parentId = overrides.id ?? 'comparison-parent';
  const projectId = overrides.projectId ?? 'project-1';
  const status = overrides.status ?? 'approved';
  const config = { instructions: 'Inspect authorization behavior', checks: ['security'], modelPolicyVersion: STATIC_REVIEW_MODEL_POLICY_VERSION };
  const parent = await repository.createReview({
    id: parentId,
    projectId,
    name: 'Previous review',
    reviewType: 'code_review',
    status,
    idempotencyKey: `parent-${parentId}`,
    scope: { artifactIds: [artifact.id] },
    config,
    lineage: { parentReviewId: null, lineageRootId: 'original-root', reusedSourceManifest: false },
  });
  const manifest = await repository.saveSourceManifest(parent.id, projectId, [{ ...artifact, contentHash: 'old-source-version' }], 'capture');
  return repository.transitionReview(parent.id, [status], {
    modelStatus: overrides.modelStatus ?? 'succeeded',
    progress: { stage: overrides.progressStage ?? 'complete', completedStages: ['persisting_evidence'], updatedAt: '2026-10-19T00:00:00.000Z' },
    sourceManifestId: manifest.id,
  }) ?? parent;
}

describe('StaticReviewOrchestrator', () => {
  it('persists source-backed paths before inference and four validated domain outcomes after it', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const provider: StaticAnalysisModelProvider = { analyze: async request => {
      expect(repository.audits.some(event => event.event === 'review_analysis_map_saved' && event.detail?.phase === 'prepared')).toBe(true);
      expect(request.systemPrompt).toContain('environment references');
      const map = readPromptAnalysisMap(request);
      return { settings: { provider: 'custom', apiFormat: 'openai-compatible', model: 'fixture' }, result: { findings: [], featureAssessments: map.features.map((feature: any) => ({
        featureId: feature.id, assessments: ['security', 'business', 'technical', 'personnel'].map(domain => ({ domain, status: 'assessed', outcome: 'no_issue_identified', summary: 'No issue identified in the supplied local branch.', evidence: feature.entryPoints })),
      })) } };
    } };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), readArtifactContent: async () => 'export function account() { return true; }', deterministic: async () => [], modelProvider: provider });
    const run = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'four-domains' });
    expect((await run.completion).status).toBe('pending_approval');
    const final = repository.audits.find(event => event.event === 'review_analysis_map_saved' && event.detail?.phase === 'assessed');
    expect(final?.detail?.analysisMap).toMatchObject({ status: 'assessed', coverage: { exhaustive: false } });
    expect(final?.detail?.analysisMap).toMatchObject({ coverage: { unresolvedEdgeCount: 1 } });
  });
  it('fails closed when no authenticated frozen-artifact reader is supplied', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator({
      repository,
      deterministic: async () => [],
      modelProvider: successfulModel(),
    });
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'missing-reader',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('failed');
    expect(finished.failureReason).toContain('authenticated frozen-artifact reader');
  });

  it('runs frozen evidence, deterministic analysis, model analysis, and enters pending approval', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'start-1',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('pending_approval');
    expect(finished.lineage.parentReviewId).toBeNull();
    expect(finished.sourceManifestId).toBeTruthy();
    expect(finished.deterministicFindingCount).toBe(0);
    expect(finished.modelFindingCount).toBe(1);
    expect(repository.manifests.get(finished.id)?.artifacts).toHaveLength(1);
    expect(repository.findings).toHaveLength(1);
    expect(repository.audits.some(event => event.event === 'model_attempt')).toBe(true);
    const steps = repository.audits.filter(event => event.event === 'harness_step_completed').map(event => event.detail?.step);
    expect(steps).toEqual(expect.arrayContaining(['select_sources', 'freeze_manifest', 'read_source', 'assess_evidence', 'run_rules', 'build_request', 'run_model', 'validate_grounding', 'validate_locations', 'deduplicate_findings', 'save_traceability', 'save_findings', 'correlate_findings']));
    expect(repository.audits.filter(event => event.event.startsWith('harness_step_')).every(event => event.detail?.executionId)).toBe(true);
  });

  it.each([false, true])('reconciles independent project reviews at completion (old model issue gone=%s)', async gone => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const first = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'independent-first' });
    await first.completion;
    const secondRunner = createStaticReviewOrchestrator({ ...baseDependencies(repository), ...(gone ? {
      modelProvider: { analyze: async request => ({ result: { findings: [], featureAssessments: completeFeatureAssessments(request) }, settings: { provider: 'mimo' as const, apiFormat: 'openai-compatible' as const, model: 'fixture' } }) },
    } : {}) });
    const second = await secondRunner.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [{ ...artifact, contentHash: 'changed-source' }], idempotencyKey: 'independent-second' });
    const finished = await second.completion;
    expect(finished.lineage.parentReviewId).toBeNull();
    const snapshot = repository.findingCorrelations.get(finished.id);
    expect(snapshot?.counts.recurring).toBe(gone ? 0 : 1);
    expect(snapshot?.counts.resolved).toBe(0); // The old comment location is outside the inspected feature references.
    expect(finished.summary).toContain('Existing findings:');
  });

  it('does not claim review completion when the existing project findings cannot be checked', async () => {
    const repository = new InMemoryStaticReviewRepository();
    vi.spyOn(repository, 'listReviews').mockRejectedValue(new Error('Project history is unavailable'));
    const runner = createStaticReviewOrchestrator(baseDependencies(repository));
    const result = await runner.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'unavailable-history' });
    expect((await result.completion).status).toBe('failed');
    expect(repository.findingCorrelations.size).toBe(0);
    expect(repository.decisions).toHaveLength(0);
  });

  it.each([true, false])('starts a fresh-source comparison and only resolves under a matching model policy (current=%s)', async currentPolicy => {
    const repository = new InMemoryStaticReviewRepository();
    const parent = await createComparisonParent(repository);
    if (!currentPolicy) delete repository.reviews.get(parent.id)!.config.modelPolicyVersion;
    await repository.saveFinding({
      id: 'old-finding', reviewId: parent.id, projectId: parent.projectId, source: 'model',
      title: 'Obsolete authorization finding', description: 'The old source lacked the check.', severity: 'high',
      category: 'security_concern', filePath: artifact.filePath, lineNumber: 1, artifactId: artifact.id,
      evidence: 'Old source omission', recommendation: 'Add authorization.', confidence: 'high',
      sourceIdentity: artifact.filePath, sourceVersion: 'old-source-version', createdAt: '2026-10-18T00:00:00.000Z',
    });
    const emptyModel: StaticAnalysisModelProvider = {
      analyze: async request => ({
        result: { findings: [], featureAssessments: completeFeatureAssessments(request) },
        settings: { provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.5' },
      }),
    };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), modelProvider: emptyModel, readArtifactContent: async () => 'export function account() { return true; }' });
    const config = { instructions: 'Inspect authorization behavior', checks: ['security'] };
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', scope: { artifactIds: [artifact.id] }, config,
      comparisonParentReviewId: parent.id, idempotencyKey: 'comparison-child', artifacts: [artifact], sourceManifestMode: 'reuse',
    });

    expect(started.review.lineage).toEqual({ parentReviewId: parent.id, lineageRootId: 'original-root', reusedSourceManifest: false });
    expect(started.review.sourceManifestId).toBeNull();
    const completed = await started.completion;
    expect(repository.manifests.get(completed.id)).toMatchObject({ mode: 'capture', artifacts: [{ contentHash: artifact.contentHash }] });
    expect(completed.sourceManifestId).toBeTruthy();
    const correlationSnapshot = repository.findingCorrelations.get(completed.id);
    if (!currentPolicy) {
      expect(correlationSnapshot?.counts.resolved).toBe(0);
      expect(correlationSnapshot?.correlations.find(item => item.parentFindingId === 'old-finding')?.resolutionEligibility).toBeUndefined();
      return;
    }
    expect(correlationSnapshot).toMatchObject({ parentReviewId: parent.id, childReviewId: completed.id, counts: { resolved: 1 } });
    expect(correlationSnapshot?.correlations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        parentFindingId: 'old-finding', childFindingId: null, classification: 'resolved',
        resolutionEligibility: expect.objectContaining({ parentSourceVersion: 'old-source-version', reviewedSourceVersion: artifact.contentHash }),
      }),
    ]));
  });

  it.each([
    ['active parent', { status: 'running' as const, progressStage: 'model_analysis' }],
    ['partial model result', { modelStatus: 'partial' as const }],
    ['incomplete execution', { progressStage: 'model_analysis' }],
  ])('rejects a comparison parent with %s', async (_label, overrides) => {
    const repository = new InMemoryStaticReviewRepository();
    const parent = await createComparisonParent(repository, overrides);
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    await expect(orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', scope: { artifactIds: [artifact.id] },
      comparisonParentReviewId: parent.id, idempotencyKey: `invalid-parent-${parent.id}`,
    })).rejects.toBeInstanceOf(ReviewLifecycleConflictError);
  });

  it('rejects a comparison parent from another project', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const parent = await createComparisonParent(repository, { id: 'foreign-parent', projectId: 'project-2' });
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    await expect(orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', scope: { artifactIds: [artifact.id] },
      comparisonParentReviewId: parent.id, idempotencyKey: 'foreign-comparison-parent',
    })).rejects.toBeInstanceOf(ReviewLifecycleConflictError);
  });

  it('does not let an in-flight idempotency key switch comparison parents', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const parentA = await createComparisonParent(repository, { id: 'parent-a' });
    const parentB = await createComparisonParent(repository, { id: 'parent-b' });
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    let releaseValidation!: () => void;
    const validationGate = new Promise<void>(resolve => { releaseValidation = resolve; });
    const firstStart = orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', scope: { artifactIds: [artifact.id] }, artifacts: [artifact],
      comparisonParentReviewId: parentA.id, idempotencyKey: 'same-comparison-start',
      validateScopeBeforeCreate: () => validationGate,
    });
    const conflictingStart = orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', scope: { artifactIds: [artifact.id] }, artifacts: [artifact],
      comparisonParentReviewId: parentB.id, idempotencyKey: 'same-comparison-start',
    });
    releaseValidation();
    const first = await firstStart;
    expect(first.review.lineage.parentReviewId).toBe(parentA.id);
    await expect(conflictingStart).rejects.toBeInstanceOf(ReviewLifecycleConflictError);
  });

  it('fails the Review when its immutable source manifest cannot be persisted', async () => {
    const repository = new InMemoryStaticReviewRepository();
    vi.spyOn(repository, 'saveSourceManifest').mockRejectedValue(new Error('manifest storage unavailable'));
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'manifest-failure',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('failed');
    expect(finished.failureReason).toContain('manifest storage unavailable');
    expect(repository.manifests.size).toBe(0);
  });

  it('never presents a Review as ready for approval when traceability persistence fails', async () => {
    const repository = new InMemoryStaticReviewRepository();
    vi.spyOn(repository, 'captureTraceabilitySnapshot').mockRejectedValue(new Error('traceability storage unavailable'));
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'traceability-failure',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('failed');
    expect(finished.failureReason).toContain('traceability storage unavailable');
    expect(repository.findings).toHaveLength(0);
  });

  it('fails rather than silently dropping findings when durable finding persistence rejects', async () => {
    const repository = new InMemoryStaticReviewRepository();
    vi.spyOn(repository, 'saveFinding').mockRejectedValue(new Error('finding storage unavailable'));
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'finding-failure',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('failed');
    expect(finished.failureReason).toContain('could not be saved');
    expect(finished.failureReason).not.toContain('finding storage unavailable');
    expect(repository.findings).toHaveLength(0);
  });

  it('uses ranked durable excerpts as context without dropping the full frozen source', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const rankedArtifact = { ...artifact, versionId: 'version-1' };
    const prompts: string[] = [];
    const context = vi.fn(async () => ({
      files: [], totalSymbols: 0, estimatedTokens: 6,
      reason: 'Retrieved one similarity-ranked chunk.',
      selectedChunks: [{ artifactVersionId: 'version-1', filePath: 'src/auth.ts', ordinal: 2, content: 'The account handler checks the request before returning data.' }],
    }));
    const modelProvider: StaticAnalysisModelProvider = {
      analyze: async request => {
        prompts.push(request.prompt);
        return { result: { findings: [], featureAssessments: completeFeatureAssessments(request) }, settings: { provider: 'custom', apiFormat: 'openai-compatible', model: 'review-model' } };
      },
    };
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), context, modelProvider });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [rankedArtifact],
      config: { instructions: 'Verify that origin callbacks preserve error handling.' }, idempotencyKey: 'ranked-context' });
    const finished = await started.completion;

    expect(finished.status).toBe('pending_approval');
    expect(context).toHaveBeenCalledWith('project-1', 'code_review', 100_000, expect.any(AbortSignal), [rankedArtifact], finished.id, expect.stringContaining('code_review'), expect.any(Function));
    expect(prompts[0]).toContain('Reviewer objective and acceptance checks:\nVerify that origin callbacks preserve error handling.');
    expect(prompts[0]).toContain('--- Artifact: src/auth.ts');
    expect(prompts[0]).toContain('The account handler checks the request before returning data.');
    expect(prompts[0]).toContain('version version-1, chunk 2');
  });

  it('flags unmatched citations and continues numbered source sweeps without auditing candidate text', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const prompts: StaticModelRequest[] = [];
    const rejectedQuote = 'MODEL_ONLY_REJECTED_SOURCE_QUOTE';
    let calls = 0;
    const modelProvider: StaticAnalysisModelProvider = {
      analyze: async request => {
        prompts.push(request);
        calls++;
        return {
          result: {
            findings: calls === 1 ? [{
              title: 'Unsupported citation', description: 'The candidate excerpt does not occur at the cited source line.',
              severity: 'medium', category: 'technical_issue', filePath: 'src/auth.ts', lineNumber: 1,
              evidence: rejectedQuote, recommendation: 'Use the exact frozen source excerpt.', confidence: 'medium',
            }] : [],
            featureAssessments: completeFeatureAssessments(request),
          },
          settings: { provider: 'custom', apiFormat: 'openai-compatible', model: 'fixture' },
        };
      },
    };
    const source = 'export function auth() {\r\n  return true;\r\n}';
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository), readArtifactContent: async () => source,
      deterministic: async () => [], modelProvider,
      retry: { baseDelayMs: 0, jitterRatio: 0, sleep: async () => undefined },
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'citation-repair' });
    const finished = await started.completion;
    const repairAudit = repository.audits.find(event => event.event === 'review_assessment_repair_scheduled');

    expect(finished.status).toBe('pending_approval');
    expect(finished.progress?.coverage).toBe('partial');
    expect(finished.modelStatus).toBe('partial');
    expect(prompts).toHaveLength(2);
    expect(prompts.every(request => request.prompt.length <= 200_000)).toBe(true);
    expect(prompts[0].systemPrompt).toContain('remove them before returning evidence');
    expect(prompts[0].prompt).toContain('1 | export function auth() {\r\n2 |   return true;\r\n3 | }');
    expect(prompts[1].repair).not.toBe(true);
    expect(prompts[1].prompt).toContain('1 | export function auth() {');
    expect(prompts[1].prompt).not.toContain(rejectedQuote);
    expect(repairAudit).toBeUndefined();
    expect(repository.findings.find(finding => finding.title === 'Unsupported citation')?.sourceLocator?.citationEvidence)
      .toMatchObject({ verification: 'needs_verification', unmatchedReferences: 1 });
    expect(repository.audits.some(event => event.event === 'review_assessment_validated')).toBe(false);
    expect(JSON.stringify(repository.audits)).not.toContain(rejectedQuote);
  });

  it('makes duplicate Start requests idempotent and executes once', async () => {
    const repository = new InMemoryStaticReviewRepository();
    let deterministicCalls = 0;
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      deterministic: async () => {
        deterministicCalls++;
        return { findings: [], persisted: false };
      },
    });
    const first = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'same' });
    const second = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'same' });
    expect(second.reused).toBe(true);
    expect(second.review.id).toBe(first.review.id);
    await Promise.all([first.completion, second.completion]);
    expect(deterministicCalls).toBe(1);
  });

  it('retains deterministic findings in a pause when the Model Provider retries are exhausted', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const modelProvider: StaticAnalysisModelProvider = {
      analyze: async () => { throw new ModelProviderError('temporarily unavailable', { code: 'server_busy', retryable: true }); },
    };
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository), modelProvider,
      retry: { baseDelayMs: 0, jitterRatio: 0, sleep: async () => undefined },
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'partial' });
    const finished = await started.completion;
    expect(finished.status).toBe('blocked');
    expect(finished.progress).toMatchObject({ stage: 'provider_paused', pauseCode: 'provider_unavailable' });
    expect(finished.modelStatus).toBe('partial');
    expect(finished.deterministicFindingCount).toBe(1);
    expect(repository.attempts).toHaveLength(3);
    expect(repository.audits.filter(event => event.event === 'review_retry_scheduled')
      .map(event => [event.detail?.attempt, event.detail?.maxAttempts, event.detail?.delayMs]))
      .toEqual([[2, 3, 1_000], [3, 3, 3_000]]);
    expect(repository.findings).toHaveLength(1);
  });

  it('resolves a provider chain per review and records attempts from primary and fallback', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const primary: StaticAnalysisModelProvider = {
      analyze: async () => { throw new ModelProviderError('temporarily unavailable', { code: 'server_busy', retryable: true }); },
    };
    const fallback = successfulModel();
    const resolveChain = vi.fn(async () => ({
      primaryProvider: primary,
      fallbackProvider: fallback,
      primaryMetadata: { provider: 'mimo', apiFormat: 'openai-compatible', model: 'primary' },
      fallbackMetadata: { provider: 'custom', apiFormat: 'openai-compatible', model: 'fallback' },
      configurationId: 'model-config-1',
    }));
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      modelProviderResolver: resolveChain,
      retry: { baseDelayMs: 0, jitterRatio: 0, sleep: async () => undefined },
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'provider-chain' });
    const finished = await started.completion;
    expect(finished.status).toBe('pending_approval');
    expect(resolveChain).toHaveBeenCalledWith(expect.objectContaining({ id: finished.id }), expect.any(AbortSignal));
    expect(repository.attempts.map(item => [item.provider, item.attempt, item.outcome])).toEqual([
      ['mimo', 1, 'retryable_error'], ['mimo', 2, 'retryable_error'], ['custom', 3, 'success'], ['mimo', 4, 'success'],
      ['mimo', 1, 'retryable_error'], ['mimo', 2, 'retryable_error'], ['custom', 3, 'success'], ['mimo', 4, 'success'],
    ]);
    expect(repository.audits.some(event => event.event === 'model_configuration_resolved')).toBe(true);
  });

  it('runs the encrypted Model Provider configuration through the real adapter and one shared attempt budget', async () => {
    const previousKey = process.env.CENTINEL_TOKEN_ENCRYPTION_KEY;
    process.env.CENTINEL_TOKEN_ENCRYPTION_KEY = 'review-provider-chain-test-key';
    try {
      const repository = new InMemoryStaticReviewRepository();
      const config = {
        id: 'configured-chain', provider: 'custom', apiFormat: 'openai-compatible', model: 'primary-model',
        baseUrl: 'https://primary.example.test/v1/chat/completions', secretCiphertext: encryptSecret('primary-secret'),
        fallbackProvider: 'custom', fallbackApiFormat: 'openai-compatible', fallbackModel: 'fallback-model',
        fallbackBaseUrl: 'https://fallback.example.test/v1/chat/completions', fallbackSecretCiphertext: encryptSecret('fallback-secret'),
      };
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url, init) => String(url).includes('primary.example.test')
        ? new Response('temporarily unavailable', { status: 503 })
        : new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ findings: [], featureAssessments: completeFeatureAssessments({ prompt: JSON.parse(String(init?.body)).messages[1].content } as StaticModelRequest) }) } }],
          usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
        }), { status: 200 }));
      const orchestrator = createStaticReviewOrchestrator({
        ...baseDependencies(repository),
        modelProviderResolver: (_review, signal) => resolveModelProviderChain(
          { getModelConfiguration: async () => config },
          { ownerId: 'owner-1', projectId: 'project-1' }, { fetchImpl, signal },
        ),
        retry: { baseDelayMs: 0, jitterRatio: 0, sleep: async () => undefined },
      });
      const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'real-configured-chain' });
      const finished = await started.completion;
      expect(finished.status).toBe('pending_approval');
      expect(finished.modelStatus).toBe('succeeded');
      expect(fetchImpl).toHaveBeenCalledTimes(6);
      expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
        config.baseUrl, config.baseUrl, config.fallbackBaseUrl, config.baseUrl, config.baseUrl, config.fallbackBaseUrl,
      ]);
      expect(fetchImpl.mock.calls.map(([, init]) => (init?.headers as Record<string, string>).Authorization)).toEqual([
        'Bearer primary-secret', 'Bearer primary-secret', 'Bearer fallback-secret', 'Bearer primary-secret', 'Bearer primary-secret', 'Bearer fallback-secret',
      ]);
      expect(repository.attempts.map(item => [item.model, item.attempt, item.outcome])).toEqual([
        ['primary-model', 1, 'retryable_error'], ['primary-model', 2, 'retryable_error'],
        ['fallback-model', 3, 'success'], ['primary-model', 1, 'retryable_error'], ['primary-model', 2, 'retryable_error'], ['fallback-model', 3, 'success'],
      ]);
      expect(JSON.stringify(repository.audits)).not.toContain('primary-secret');
      expect(JSON.stringify(repository.audits)).not.toContain('fallback-secret');
    } finally {
      if (previousKey === undefined) delete process.env.CENTINEL_TOKEN_ENCRYPTION_KEY;
      else process.env.CENTINEL_TOKEN_ENCRYPTION_KEY = previousKey;
    }
  });

  it('holds a durable lease and checkpoints each stage until terminal completion', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const leases = new InMemoryReviewLeaseRepository();
    const leaseCoordinator = new ReviewLeaseCoordinator(leases, {
      workerId: 'worker-1', leaseDurationMs: 5_000, heartbeatIntervalMs: 1_000,
    });
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      leaseCoordinator,
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'leased' });
    const finished = await started.completion;
    expect(finished.status).toBe('pending_approval');
    expect(leases.checkpoints.get(finished.id)).toMatchObject({
      stage: 'complete',
      completedStages: ['freezing_sources', 'indexing_context', 'deterministic_analysis', 'model_analysis', 'persisting_evidence'],
      detail: { resumeStrategy: 'replay_frozen_inputs' },
    });
    expect(leases.leases.has(finished.id)).toBe(false);
  });

  it('resumes a reconciled queued Review using its frozen source manifest when present', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const queued = await repository.createReview({
      projectId: 'project-1', name: 'Recovered Review', reviewType: 'code_review', status: 'queued', idempotencyKey: 'recovered',
      scope: {}, config: {}, lineage: { parentReviewId: null, lineageRootId: 'root-recovered', reusedSourceManifest: false },
    });
    const manifest = await repository.saveSourceManifest!(queued.id, queued.projectId, [artifact], 'capture');
    await repository.transitionReview(queued.id, ['queued'], { sourceManifestId: manifest.id });
    const resumed = await orchestrator.resumeQueuedReview(queued.id);
    const finished = await resumed.completion;
    expect(finished.status).toBe('pending_approval');
    expect(repository.audits.some(event => event.event === 'source_manifest_reused')).toBe(true);
  });

  it('preserves a connected source stale classification when its frozen content cannot be read', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      readArtifactContent: async () => { throw new Error('cached bytes unavailable'); },
      evidenceSourceState: async () => ({ state: 'stale', detail: 'Provider disconnected.' }),
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'stale-source' });
    const finished = await started.completion;
    expect(finished.status).toBe('failed');
    expect(finished.modelStatus).toBe('partial');
    expect(repository.evidenceAssessments.get(finished.id)?.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'source_stale', severity: 'warning' }),
    ]));
  });

  it('cancels an active review and prevents a later success transition', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const controller = { resolve: undefined as (() => void) | undefined };
    const modelProvider: StaticAnalysisModelProvider = {
      analyze: async ({ signal }) => await new Promise((_resolve, reject) => {
        controller.resolve = () => reject(new DOMException('aborted', 'AbortError'));
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }),
    };
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository), modelProvider,
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'cancel' });
    await vi.waitFor(async () => {
      const current = await repository.getReview(started.review.id);
      expect(current?.status).toBe('running');
    });
    const cancelled = await orchestrator.cancel({ reviewId: started.review.id, idempotencyKey: 'cancel-action' });
    expect(cancelled.status).toBe('cancelled');
    const finished = await started.completion;
    expect(finished.status).toBe('cancelled');
    expect((await orchestrator.cancel({ reviewId: started.review.id, idempotencyKey: 'cancel-action-again' })).status).toBe('cancelled');
    expect(repository.audits.filter(event => event.event === 'review_cancelled')).toHaveLength(1);
  });

  it('cancels a held provider-configuration lookup before any model attempt', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const resolver = vi.fn((_review, signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository), modelProviderResolver: resolver,
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'cancel-provider-lookup' });
    await vi.waitFor(() => expect(resolver).toHaveBeenCalled());
    expect(resolver.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
    const cancelled = await orchestrator.cancel({ reviewId: started.review.id, idempotencyKey: 'cancel-provider-lookup-action' });
    const finished = await started.completion;
    expect(cancelled.status).toBe('cancelled');
    expect(finished.status).toBe('cancelled');
    expect(repository.attempts).toHaveLength(0);
  });

  it('publishes a stopped Review only after supported findings from completed analysis are saved', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const updateProgress = repository.updateProgress.bind(repository);
    let enterSave!: () => void;
    let releaseSave!: () => void;
    const reachedSave = new Promise<void>(resolve => { enterSave = resolve; });
    const held = new Promise<void>(resolve => { releaseSave = resolve; });
    vi.spyOn(repository, 'updateProgress').mockImplementation(async (id, progress) => {
      if (progress.stage === 'persisting_evidence') {
        enterSave();
        await held;
      }
      await updateProgress(id, progress);
    });
    let onStop!: () => void;
    const stopRequested = new Promise<void>(resolve => { onStop = resolve; });
    const provider = successfulModel();
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), modelProvider: {
      analyze: request => {
        request.signal?.addEventListener('abort', onStop, { once: true });
        return provider.analyze(request);
      },
    } });
    const started = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [artifact] });
    await reachedSave;
    const cancel = orchestrator.cancel({ reviewId: started.review.id });
    try {
      await stopRequested;
      expect(await repository.getReview(started.review.id)).toMatchObject({ status: 'running' });
    } finally {
      releaseSave();
    }
    expect(await cancel).toMatchObject({ status: 'cancelled', modelFindingCount: 1 });
    expect(await started.completion).toMatchObject({ status: 'cancelled', modelFindingCount: 1 });
    expect(repository.findings.filter(finding => finding.source === 'model')).toEqual([
      expect.objectContaining({ title: 'Missing authorization check', filePath: artifact.filePath, lineNumber: 1, reviewId: started.review.id }),
    ]);
  });

  it('stops a Review when its provider ignores the cancellation signal', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const analyze = vi.fn(() => new Promise<never>(() => {}));
    const orchestrator = createStaticReviewOrchestrator({ ...baseDependencies(repository), modelProvider: { analyze } });
    const started = await orchestrator.start({ projectId: artifact.projectId, reviewType: 'code_review', artifacts: [artifact] });
    await vi.waitFor(() => expect(analyze).toHaveBeenCalled());
    expect(await orchestrator.cancel({ reviewId: started.review.id })).toMatchObject({ status: 'cancelled' });
    expect(repository.attempts).toEqual([expect.objectContaining({ outcome: 'cancelled' })]);
  });

  it('keeps both frozen Reviews in the same project and suppresses a requirement-only repeat after the fix', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const cart = { ...artifact, fileName: 'server.js', filePath: 'server.js' };
    const requirement: Artifact = { ...artifact, id: 'requirement-3', type: 'requirement',
      fileName: 'requirements.md', filePath: 'docs/requirements.md', contentHash: 'requirements-v1' };
    const rule = 'Each quantity must be a whole number from 1 to 10.';
    const original = 'export function readQuantity(item) { return Number(item.quantity); }';
    const corrected = 'export function readQuantity(item) { const quantity = Number(item.quantity); if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) return null; return quantity; }';
    const runVersion = async (code: string, fixed: boolean, repeatUnsupportedClaim = false) => {
      const source = { ...cart, contentHash: fixed ? 'corrected-v2' : 'original-v1' };
      const modelProvider: StaticAnalysisModelProvider = { analyze: async request => {
        const response = emptyBatchResponse(request);
        if (fixed && !repeatUnsupportedClaim) {
          if (request.prompt.includes(`--- Artifact: ${source.filePath} (`)) {
            expect(request.prompt).toContain(corrected);
            expect(request.prompt).not.toContain(original);
          }
          return response;
        }
        const anchored = fixed ? requirement : source;
        const containsAnchor = request.prompt.includes(`--- Artifact: ${anchored.filePath} (`);
        const title = 'Server does not reject out-of-range quantities';
        return { ...response, result: { ...response.result, findings: containsAnchor ? [{
          title, description: 'Quantities outside the documented range are accepted.',
          filePath: anchored.filePath, artifactId: anchored.id, sourceVersion: anchored.contentHash,
          lineNumber: 1, evidence: fixed ? rule : original, category: 'document', issueType: 'implementation_gap',
          severity: 'medium', recommendation: 'Check integer values and allowed range before returning.', confidence: 'high',
        }] : [] } };
      } };
      const runner = createStaticReviewOrchestrator({
        ...baseDependencies(repository), modelProvider, deterministic: async () => [],
        readArtifactContent: async artifact => artifact.id === requirement.id ? rule : code,
      });
      const started = await runner.start({ projectId: artifact.projectId, reviewType: 'code_review',
        idempotencyKey: !fixed ? 'cart-before-fix' : repeatUnsupportedClaim ? 'cart-after-fix-unsupported-claim' : 'cart-after-fix',
        artifacts: [source, requirement] });
      const review = await started.completion;
      return { review, findings: await repository.listReviewFindings(review.id) };
    };
    const baseline = await runVersion(original, false);
    expect(baseline.review).toMatchObject({ status: 'pending_approval', modelFindingCount: 1 });
    expect(baseline.findings[0]).toMatchObject({ filePath: cart.filePath, sourceVersion: 'original-v1' });
    const partial = await runVersion(corrected, true, true);
    expect(partial.review).toMatchObject({ status: 'pending_approval', modelFindingCount: 0,
      progress: { coverage: 'partial', unverifiedParts: expect.arrayContaining([expect.objectContaining({ reason: 'semantic_support' })]) } });
    expect(partial.findings).toEqual([]);
    const fixed = await runVersion(corrected, true);
    expect(fixed.review).toMatchObject({ status: 'pending_approval', modelStatus: 'succeeded', modelFindingCount: 0 });
    expect(fixed.findings).toEqual([]);
    expect(fixed.review.projectId).toBe(baseline.review.projectId);
    expect(fixed.review.sourceManifestId).toBeTruthy();
    expect(fixed.review.sourceManifestId).not.toBe(baseline.review.sourceManifestId);
    for (const [review, sourceHash] of [[baseline.review, 'original-v1'], [fixed.review, 'corrected-v2']] as const) {
      const frozen = await repository.loadSourceManifestArtifacts(review.sourceManifestId!);
      expect(frozen?.find(entry => entry.id === cart.id)?.contentHash).toBe(sourceHash);
    }
    expect(await repository.listReviewFindings(baseline.review.id)).toEqual(baseline.findings);
  });

  it('cancels a held Supabase-style grounding lookup during source freezing', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const groundingRepository = new InMemoryGroundingRepository();
    const lookup = vi.spyOn(groundingRepository, 'listConfirmedRequirements').mockImplementation((_projectId, _ids, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }));
    const modelProvider = { analyze: vi.fn(successfulModel().analyze) };
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository), groundingRepository, modelProvider,
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'cancel-grounding-lookup' });
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(lookup.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal);
    await orchestrator.cancel({ reviewId: started.review.id, idempotencyKey: 'cancel-grounding-action' });
    expect((await started.completion).status).toBe('cancelled');
    expect(modelProvider.analyze).not.toHaveBeenCalled();
  });

  it('rejects Cancel and Retry after a Review reaches pending approval without false cancellation audit', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator(baseDependencies(repository));
    const started = await orchestrator.start({
      projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'terminal-guard',
    });
    const finished = await started.completion;
    expect(finished.status).toBe('pending_approval');
    await expect(orchestrator.cancel({ reviewId: finished.id })).rejects.toBeInstanceOf(ReviewLifecycleConflictError);
    await expect(orchestrator.retry({ reviewId: finished.id })).rejects.toBeInstanceOf(ReviewLifecycleConflictError);
    expect((await repository.getReview(finished.id))?.status).toBe('pending_approval');
    expect(repository.audits.some(event => event.event === 'review_cancelled')).toBe(false);
  });

  it('does not turn an aborted artifact read into an evidence sufficiency failure', async () => {
    const repository = new InMemoryStaticReviewRepository();
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      readArtifactContent: async (_item, signal) => {
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        });
      },
    });
    const started = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'cancel-read' });
    await vi.waitFor(() => expect(repository.reviews.get(started.review.id)?.status).toBe('running'));
    const cancelled = await orchestrator.cancel({ reviewId: started.review.id, idempotencyKey: 'cancel-read-action' });
    const finished = await started.completion;
    expect(cancelled.status).toBe('cancelled');
    expect(finished.status).toBe('cancelled');
  });

  it('retries as an immutable child with shared lineage and idempotency', async () => {
    const repository = new InMemoryStaticReviewRepository();
    let shouldFail = true;
    const orchestrator = createStaticReviewOrchestrator({
      ...baseDependencies(repository),
      deterministic: async () => {
        if (shouldFail) throw new Error('index failed');
        return { findings: [], persisted: false };
      },
    });
    const first = await orchestrator.start({ projectId: 'project-1', reviewType: 'code_review', artifacts: [artifact], idempotencyKey: 'original' });
    const failed = await first.completion;
    expect(failed.status).toBe('failed');
    shouldFail = false;
    const retried = await orchestrator.retry({ reviewId: failed.id, idempotencyKey: 'retry-1' });
    const retriedAgain = await orchestrator.retry({ reviewId: failed.id, idempotencyKey: 'retry-1' });
    const child = await retried.completion;
    expect(retriedAgain.review.id).toBe(child.id);
    expect(child.id).not.toBe(failed.id);
    expect(child.lineage.parentReviewId).toBe(failed.id);
    expect(child.lineage.lineageRootId).toBe(failed.lineage.lineageRootId);
    expect(failed.status).toBe('failed');
  });
});
