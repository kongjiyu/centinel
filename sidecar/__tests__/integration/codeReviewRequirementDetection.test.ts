import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import type { Artifact } from '../../src/artifacts.js';
import type { AuthenticatedRequest, AuthGateway } from '../../src/auth/gateway.js';
import * as application from '../../src/applicationApi.js';
import { CentinelApplicationRepository } from '../../src/applicationRepository.js';
import { createSidecarServer } from '../../src/index.js';
import type { ProjectReadinessCoordinator } from '../../src/readiness/service.js';
import { InMemoryGroundingRepository } from '../../src/review/grounding.js';
import * as groundingProvider from '../../src/review/groundingProvider.js';
import { InMemoryStaticReviewRepository } from '../../src/review/repository.js';
import { SourceIndexCoordinator, SourceIndexStopped } from '../../src/review/sourceIndexJobs.js';
import { SupabaseStaticReviewRepository } from '../../src/review/supabaseRepository.js';
import { SupabaseCentinelStore } from '../../src/store/index.js';
import * as staticRuntime from '../../src/runtime/staticReviewRuntime.js';
import * as staticEngine from '../../src/staticEngine.js';
import { readPromptAnalysisMap } from '../fixtures/promptAnalysisMap.js';

it('runs versioned detection before Code Review over HTTP, including manual and empty-result reuse', async () => {
  const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ownerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const reviewRepository = new InMemoryStaticReviewRepository();
  const grounding = new InMemoryGroundingRepository();
  const order: string[] = [];
  const artifacts = new Map<string, { artifact: Artifact; content: string }>();
  const source = (id: string, fileName: string, content: string, kind: Pick<Artifact, 'type' | 'source'>) => {
    const artifact: Artifact = { ...kind, id, projectId, fileName, filePath: fileName, originalPath: null, createdAt: '',
      contentHash: createHash('sha256').update(content).digest('hex') };
    artifacts.set(id, { artifact, content });
    return artifact;
  };
  const document = { type: 'requirement', source: 'repository' } as const;
  const code = source('code', 'pricing.ts', 'export function total() { return 2; }', { type: 'source_code', source: 'repository' });
  const spec = source('spec', 'requirements.md', '# Features\n## Pricing\n- Show the order total.', document);
  const empty = source('empty', 'notes.md', '# Notes\nNo requirements here.', { type: 'other', source: 'documents' });
  const readme = source('readme', 'README.md', '# Local development', document);
  const modelSettings = { provider: 'mimo', apiFormat: 'openai-compatible', model: 'fixture' } as const;
  const detect = vi.fn(async ({ prompt }: { prompt: string }) => {
    const [, name] = /^Artifact: (.+)/.exec(prompt)!;
    order.push(`detect:${name}`);
    const excerpt = prompt.split('\n').at(-1)!.replace(/^- /, '');
    return { result: { requirements: name === 'notes.md' ? [] : [{ title: excerpt, statement: excerpt, sourceLocator: { excerpt } }] }, settings: modelSettings };
  });
  const auth = { userId: ownerId, accessToken: 'fixture-token', client: {} } as AuthenticatedRequest;
  const gateway = { authenticate: async () => auth, requireProjectMember: async (_auth: AuthenticatedRequest, id: string) => {
    expect(id).toBe(projectId);
  } } as AuthGateway;

  vi.stubEnv('CENTINEL_AI_ASSESSMENT_PAUSED', '0');
  vi.stubEnv('CENTINEL_AI_ASSESSMENT_PROJECT_ALLOWLIST', projectId);
  vi.spyOn(application, 'listClientArtifacts').mockImplementation(async () => [...artifacts.values()].map(value => value.artifact));
  vi.spyOn(application, 'getClientArtifact').mockImplementation(async (_client, _owner, id) => artifacts.get(id)?.artifact ?? null);
  vi.spyOn(application, 'readClientArtifactBytes').mockImplementation(async (_client, _owner, artifact) => Buffer.from(artifacts.get(artifact.id)!.content));
  vi.spyOn(CentinelApplicationRepository.prototype, 'validateReviewScope').mockResolvedValue(undefined);
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'hasCodeReviewProviderPause').mockResolvedValue(false);
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'listQueuedCodeReviewAdmissions').mockResolvedValue([]);
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'getReview').mockImplementation(id => reviewRepository.getReview(id));
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'listRequirementCandidates').mockImplementation((id, status) => grounding.listRequirementCandidates(id, status));
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'saveRequirementCandidates').mockImplementation(rows => grounding.saveRequirementCandidates(rows));
  vi.spyOn(SupabaseStaticReviewRepository.prototype, 'saveRequirementDetectionReceipt').mockImplementation((...args) => grounding.saveRequirementDetectionReceipt(...args));
  vi.spyOn(SupabaseCentinelStore.prototype, 'listDecisions').mockResolvedValue([]);
  vi.spyOn(groundingProvider, 'createGroundingModelProvider').mockReturnValue({ analyze: detect });
  vi.spyOn(SourceIndexCoordinator.prototype, 'ensure').mockRejectedValue(new SourceIndexStopped('native_index_unavailable'));
  vi.spyOn(staticEngine, 'runStaticAnalysis').mockImplementation(async () => { order.push('review'); return []; });
  vi.spyOn(staticRuntime, 'createRefreshableStaticReviewRuntime').mockReturnValue({
    recoverExpiredReviews: async () => ({ requeued: [] }),
    dependencies: { repository: reviewRepository, groundingRepository: grounding,
      modelProviderResolver: async () => ({ configurationId: 'fixture', primaryMetadata: modelSettings,
        fallbackProvider: null, fallbackMetadata: null, primaryProvider: { analyze: async request => ({
          result: request.stage === 'model_analysis:artifact_governance' ? { categories: [] } : {
            findings: [], featureAssessments: readPromptAnalysisMap(request).features.map(feature => ({
              featureId: feature.id, assessments: ['security', 'business', 'technical', 'personnel'].map(domain => ({
                domain, status: 'assessed', outcome: 'no_issue_identified', summary: 'The operation returns its configured total.', evidence: feature.entryPoints,
              })),
            })),
          }, settings: modelSettings,
        }) },
      }),
    },
  } as ReturnType<typeof staticRuntime.createRefreshableStaticReviewRuntime>);
  const readiness = { adoptSession: vi.fn(), close: vi.fn() } as unknown as ProjectReadinessCoordinator;
  const server = createSidecarServer(gateway, { readinessCoordinator: readiness });
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/projects/${projectId}`;
    const post = (path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let runNumber = 0;
    async function run(expected: string[], successful = true) {
      order.length = 0;
      const response = await post('/static-sessions', { scopeMode: 'full', artifactIds: [...artifacts.keys()], idempotencyKey: `review-${++runNumber}` });
      expect(response.status).toBe(201);
      const { id } = await response.json() as { id: string };
      await expect.poll(async () => {
        const response = await fetch(`${base}/static-sessions/${id}`);
        return response.json();
      }, { timeout: 4_000 }).toMatchObject({ status: successful ? 'pending_approval' : 'failed' });
      expect(order).toEqual(successful ? [...expected, 'review'] : expected);
      expect(reviewRepository.audits.some(event => event.reviewId === id && event.detail?.step === 'detect_requirements'
        && event.event === (successful ? 'harness_step_completed' : 'harness_step_failed'))).toBe(true);
    }

    await run(['detect:requirements.md', 'detect:notes.md']);
    await run([]);
    source(spec.id, spec.fileName, '# Features\n## Pricing\n- Show totals in US dollars.', document);
    source('refund', 'refund-requirements.md', '# Refunds\n- Show the refund total.', document);
    await run(['detect:requirements.md', 'detect:refund-requirements.md']);

    const manual = source('manual', 'shipping-requirements.md', '# Shipping\n- Show shipping costs.', document);
    expect((await post('/requirement-candidates/extract', { artifactId: manual.id })).status).toBe(201);
    await run([]);
    const changed = source(spec.id, spec.fileName, '# Pricing\n- Show taxes as a separate line.', document);
    detect.mockImplementationOnce(async () => {
      order.push('detect:requirements.md');
      return { result: { requirements: [{ title: '' }] }, settings: modelSettings };
    });
    await run(['detect:requirements.md'], false);
    expect(await grounding.listRequirementDetectionReceipts(projectId)).not.toContain(`${changed.id}:${changed.contentHash}`);
    await run(['detect:requirements.md']);
    const candidates = await (await fetch(`${base}/requirement-candidates`)).json() as Array<{ status: string; sourceLocator: { artifactId: string } }>;
    expect(candidates.map(row => row.sourceLocator.artifactId)).toEqual([spec.id, spec.id, 'refund', manual.id, spec.id]);
    expect(candidates.every(row => row.status === 'pending_confirmation')).toBe(true);
    expect(candidates.some(row => [code.id, empty.id, readme.id].includes(row.sourceLocator.artifactId))).toBe(false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
}, 25_000);
