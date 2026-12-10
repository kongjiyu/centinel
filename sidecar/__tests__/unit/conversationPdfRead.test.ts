import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import PDFDocument from 'pdfkit';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { resolveConversationEvidence } from '../../src/conversation/evidence.js';
import { planConversation } from '../../src/conversation/plan.js';
import { validateConversationPlan } from '../../src/conversation/service.js';
import type { ConversationRequest } from '../../src/conversation/types.js';
import { ModelProviderError } from '../../src/review/retry.js';
import { sourceByteHash } from '../../src/review/sourceText.js';

const mocks = vi.hoisted(() => ({ analyze: vi.fn(), vision: vi.fn(), configure: vi.fn(), download: vi.fn(), artifacts: vi.fn() }));
vi.mock('../../src/applicationRepository.js', () => ({ CentinelApplicationRepository: class {
  downloadFrozenArtifactVersion = mocks.download;
  async getProject() { return { id: 'project', name: 'Project context fixture', description: null }; }
} }));
vi.mock('../../src/applicationApi.js', () => ({ listClientArtifacts: mocks.artifacts }));
vi.mock('../../src/review/modelProviderResolver.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/review/modelProviderResolver.js')>(), resolveModelProviderChain: mocks.configure,
}));
vi.mock('../../src/store/index.js', () => ({ SupabaseCentinelStore: class { async saveModelUsage() {} } }));

const client = createClient('http://127.0.0.1:37702', 'synthetic-test-key', {
  global: { fetch: async input => {
    const url = new URL(String(input));
    expect(url.searchParams.get('project_id')).toBe('eq.project');
    const entity = url.searchParams.get('entity_type');
    if (entity === 'eq.project_conversation') expect(url.searchParams.get('actor_id')).toBe('eq.owner');
    return Response.json(url.pathname.endsWith('/review_sessions') ? [{ id: 'saved-review', status: 'completed' }] : []);
  } },
});
const signal = new AbortController().signal;
const fixture = { id: 'doc', versionId: 'v1', fileName: 'manual.pdf', filePath: 'manual.pdf' };
const evidenceId = 'artifact:doc';
const record = { id: 'request', projectId: 'project', ownerId: 'owner', input: { text: 'Where does the Escalation arrow lead?', mode: 'code' } } as ConversationRequest;
const clarification = { action: 'clarify', reply: 'I’ll look at the page.', citations: [], scope: [] };
const answer = { action: 'explain', reply: 'On page 83 the Escalation arrow leads to the support queue.', citations: [evidenceId], scope: [] };
let document: Buffer;
let scan: Buffer;

async function pdf(draw: (document: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', bytes => chunks.push(bytes));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  draw(doc);
  doc.end();
  return done;
}

beforeAll(async () => {
  document = await pdf(doc => {
    for (let page = 1; page <= 83; page++) {
      if (page > 1) doc.addPage();
      doc.text(page === 83 ? 'Escalation' : 'Routine documentation. '.repeat(12));
    }
  });
  scan = await pdf(doc => { doc.rect(10, 10, 40, 40).fill('blue'); });
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.configure.mockImplementation(async (_repository, { purpose }) => ({
    primaryProvider: { analyze: (request: { imagePaths?: string[] }) => request.imagePaths ? mocks.vision(request) : mocks.analyze(request) },
    primaryMetadata: { provider: 'custom', apiFormat: 'openai-compatible', model: purpose },
  }));
});

async function attach(bytes: Buffer) {
  mocks.artifacts.mockResolvedValue([{ ...fixture, contentHash: sourceByteHash(bytes) }]);
  mocks.download.mockResolvedValue(bytes);
  return resolveConversationEvidence(client, 'owner', 'project', [{ artifactId: fixture.id }], signal, true, record.input.text);
}

it('reads a relevant page with the selected provider before supplying any extracted text', async () => {
  const evidence = await attach(document);
  expect(JSON.parse(evidence[0].text).content).not.toContain('Escalation');
  mocks.analyze.mockImplementation(async ({ prompt }) => {
    expect(JSON.parse(JSON.parse(prompt).evidence[0].text)).toEqual({ path: 'manual.pdf' });
    const pdf = JSON.parse(prompt).pdfAttachments[0];
    expect(pdf).toMatchObject({ evidenceId, pageCount: 83, matchingPages: [83] });
    return { result: { ...clarification, pdfRead: { evidenceId, pages: pdf.matchingPages } } };
  });
  let paths: string[] = [];
  mocks.vision.mockImplementation(async ({ prompt, imagePaths }) => {
    paths = imagePaths;
    expect(paths.map(path => basename(path))).toEqual(['page-83.png']);
    expect(readFileSync(paths[0]).subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'));
    expect(JSON.parse(prompt)).toMatchObject({ openedPdf: { evidenceId, pages: [83] },
      project: { id: 'project', name: 'Project context fixture' },
      savedChecks: [{ id: 'saved-review-saved-review', code: ['saved-review', 'completed'] }] });
    expect(JSON.parse(JSON.parse(prompt).evidence[0].text)).toEqual({ path: 'manual.pdf' });
    return { result: { ...answer, pdfReadable: true } };
  });
  const result = await planConversation(() => client, record, evidence, signal);
  expect(validateConversationPlan(result, evidence, 'code').reply).toEqual(answer.reply);
  expect(mocks.download).toHaveBeenLastCalledWith({ projectId: 'project', artifactId: fixture.id, versionId: fixture.versionId,
    expectedContentHash: sourceByteHash(document) }, signal);
  expect(mocks.vision).toHaveBeenCalledOnce();
  expect(mocks.analyze).toHaveBeenCalledOnce();
  expect(mocks.configure).toHaveBeenCalledOnce();
  expect(existsSync(paths[0])).toBe(false);
});

it('stops an oversized full text prompt before calling the provider', async () => {
  const evidence = [{ id: 'sample', hash: 'test', text: 'x'.repeat(63_000) }];
  await expect(planConversation(() => client, record, evidence, signal)).rejects.toMatchObject({ code: 'conversation_context_limit' });
  expect(mocks.analyze).not.toHaveBeenCalled();
  expect(mocks.vision).not.toHaveBeenCalled();
});

it('allows a scanned attachment citation only on the read-only answer produced with its image', async () => {
  const evidence = await attach(scan);
  expect(evidence[0].unavailable).toBe(true);
  const visualAnswer = { ...answer, reply: 'Page 1 shows a blue box.', pdfReadable: true };
  expect(() => validateConversationPlan({ ...visualAnswer }, evidence, 'code')).toThrow('exact supporting evidence');
  mocks.analyze.mockResolvedValue({ result: { ...clarification, pdfRead: { evidenceId, pages: [1] } } });
  mocks.vision.mockResolvedValue({ result: visualAnswer });
  const result = await planConversation(() => client, record, evidence, signal);
  expect(validateConversationPlan(result, evidence, 'code').citations).toEqual([evidenceId]);
  expect(() => validateConversationPlan({ ...visualAnswer, action: 'code', scope: [fixture.id] }, evidence, 'code')).toThrow('scope is not bound');
});

it.each([{ evidenceId: 'artifact:other', pages: [1] }, { evidenceId, pages: [2] }])('rejects an unknown attachment or page before a second download or provider call', async pdfRead => {
  const evidence = await attach(scan);
  mocks.analyze.mockResolvedValue({ result: { ...clarification, pdfRead } });
  expect(await planConversation(() => client, record, evidence, signal)).toMatchObject({ action: 'clarify', citations: [] });
  expect(mocks.download).toHaveBeenCalledOnce();
  expect(mocks.vision).not.toHaveBeenCalled();
});

it('stops on vision provider capacity without another request', async () => {
  const evidence = await attach(scan);
  mocks.analyze.mockResolvedValue({ result: { ...clarification, pdfRead: { evidenceId, pages: [1] } } });
  mocks.vision.mockRejectedValue(Object.assign(new Error('quota'), { code: 'quota_exhausted' }));
  await expect(planConversation(() => client, record, evidence, signal)).rejects.toMatchObject({ code: 'quota_exhausted' });
  expect(mocks.vision).toHaveBeenCalledOnce();
});

it('does not invent text fallback when a scan has no embedded text', async () => {
  const evidence = await attach(scan);
  mocks.analyze.mockResolvedValue({ result: { ...clarification, pdfRead: { evidenceId, pages: [1] } } });
  mocks.vision.mockResolvedValue({ result: { ...clarification, pdfReadable: false } });
  expect(await planConversation(() => client, record, evidence, signal)).toMatchObject({ action: 'clarify', reply: expect.stringContaining('extract text') });
  expect(mocks.analyze).toHaveBeenCalledOnce();
  expect(mocks.vision).toHaveBeenCalledOnce();
});

it.each(['unreadable', 'image rejected'])('falls back to the selected pages’ extracted text when the visual read is %s', async failure => {
  const evidence = await attach(document);
  mocks.analyze.mockResolvedValueOnce({ result: { ...clarification, pdfRead: { evidenceId, pages: [83] } } });
  if (failure === 'unreadable') mocks.vision.mockResolvedValue({ result: { ...clarification, pdfReadable: false } });
  else mocks.vision.mockRejectedValue(new ModelProviderError('Unsupported image content', { code: 'http_400', retryable: false }));
  mocks.analyze.mockImplementationOnce(async ({ prompt, stage }) => {
    expect(stage).toBe('conversation_pdf_text_fallback');
    expect(JSON.parse(JSON.parse(prompt).evidence[0].text)).toEqual({ excerpts: [{ page: 83, text: 'Escalation' }] });
    return { result: { ...answer, reply: 'The extracted text on page 83 says Escalation. The arrow’s destination is unclear.' } };
  });
  const result = await planConversation(() => client, record, evidence, signal);
  expect(validateConversationPlan(result, evidence, 'code')).toMatchObject({ action: 'explain', reply: expect.stringContaining('extracted text') });
  expect(mocks.vision).toHaveBeenCalledOnce();
  expect(mocks.configure).toHaveBeenCalledOnce();
});

it('rejects changed original bytes before rendering or calling the vision model', async () => {
  const evidence = await attach(scan);
  mocks.analyze.mockResolvedValue({ result: { ...clarification, pdfRead: { evidenceId, pages: [1] } } });
  mocks.download.mockResolvedValue(document);
  await expect(planConversation(() => client, record, evidence, signal)).rejects.toThrow('do not match the frozen source');
  expect(mocks.vision).not.toHaveBeenCalled();
});
