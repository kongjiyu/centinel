import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { api as realApi } from '../api/client';
import { documentType, folderName, githubRepositoryName, startCheck } from './runner';
import { getCheck, resetCheckStore } from './store';
import type { ProjectReadinessStatus } from '../types';

type Api = typeof realApi;

function fakeApi(overrides: Partial<Record<keyof Api, unknown>> = {}): Api {
  return {
    createProject: vi.fn().mockResolvedValue({ id: 'p-new', name: 'shop', description: '', workspacePath: '/work/shop', createdAt: '', updatedAt: '' }),
    importRepoArtifacts: vi.fn().mockResolvedValue({ imported: [], skipped: ['logo.png'] }),
    uploadArtifact: vi.fn().mockResolvedValue({ id: 'doc' }),
    startCheckReadiness: vi.fn(async projectId => ({ projectId, status: 'idle' })),
    listArtifacts: vi.fn().mockResolvedValue([{ id: 'a1', type: 'source_code' }, { id: 'a2', type: 'coding_standard' }, { id: 'a3', type: 'other', currency: { deprecated: true } }]),
    listRequirements: vi.fn().mockResolvedValue([{ id: 'req-1' }]),
    createStaticSession: vi.fn().mockResolvedValue({ id: 'review-1' }),
    startAutoTest: vi.fn().mockResolvedValue({ id: 'auto-1' }),
    listConnectedSources: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as Api;
}

const until = async (predicate: () => boolean) => { for (let i = 0; i < 50 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 0)); };

describe('check runner', () => {
  beforeEach(() => resetCheckStore());

  it('finishes readiness after source preparation and before starting either Check lane', async () => {
    let finish!: (status: ProjectReadinessStatus) => void;
    const startCheckReadiness = vi.fn(() => new Promise<ProjectReadinessStatus>(resolve => { finish = resolve; }));
    const api = fakeApi({ startCheckReadiness });
    const check = startCheck({ folder: '/work/shop', documents: [{ name: 'design.md', base64: 'ZGVzaWdu' }],
      focus: '', mode: 'both' }, { api, projects: () => [] });
    await until(() => !!finish);
    expect(api.uploadArtifact).toHaveBeenCalledBefore(startCheckReadiness);
    expect(getCheck(check.id)).toMatchObject({ prepStep: 'readiness', readiness: { state: 'checking' } });
    expect(api.createStaticSession).not.toHaveBeenCalled();
    expect(api.startAutoTest).not.toHaveBeenCalled();
    const assessedAt = '2026-12-09T02:00:00.000Z';
    finish({
      projectId: 'p-new', status: 'completed', requestId: 'readiness', trigger: 'before_check', requestedAt: assessedAt,
      startedAt: assessedAt, completedAt: assessedAt, error: null, stale: false,
      snapshot: { id: 'snapshot', projectId: 'p-new', sourceFingerprint: 'version', assessedAt, categories: [
        { id: 'standards', label: 'Coding standards', state: 'missing', sourceCount: 0, checksPassed: 0, checksTotal: 3, gapIds: ['gap'] },
      ], findings: [
        { id: 'gap', category: 'standards', title: 'Coding standards are missing', description: '', recommendation: '', severity: 'warning', references: [] },
      ] },
    });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(getCheck(check.id)).toMatchObject({ readiness: { state: 'completed', missing: ['standards'] }, reviewId: 'review-1', autoTestId: 'auto-1' });
  });

  it('assigns the agent title without waiting to start the check', async () => {
    let finishTitle!: (result: { title: string }) => void;
    const generateCheckTitle = vi.fn(() => new Promise<{ title: string }>(resolve => { finishTitle = resolve; }));
    const api = fakeApi({ generateCheckTitle });
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, documents: [], focus: 'Check prices at checkout', mode: 'code' },
      { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(getCheck(check.id)?.title).toBeUndefined();
    expect(generateCheckTitle).toHaveBeenCalledExactlyOnceWith(project.id, { focus: 'Check prices at checkout', mode: 'code', documents: [] });
    finishTitle({ title: 'Checkout Pricing' });
    await until(() => getCheck(check.id)?.title === 'Checkout Pricing');
    expect(getCheck(check.id)).toMatchObject({ title: 'Checkout Pricing', phase: 'running', reviewId: 'review-1' });
  });

  it('reads names from folders and GitHub links and labels documents by name only', () => {
    expect(folderName('/Users/me/work/shop/')).toBe('shop');
    expect(folderName('C:\\work\\portal')).toBe('portal');
    expect(githubRepositoryName('https://github.com/cypress-io/cypress-realworld-app.git')).toBe('cypress-io/cypress-realworld-app');
    expect(githubRepositoryName('https://gitlab.com/a/b')).toBeNull();
    expect(documentType('requirements.md')).toBe('requirement');
    expect(documentType('coding-standards.pdf')).toBe('coding_standard');
    expect(documentType('architecture.md')).toBe('design');
    expect(documentType('notes.txt')).toBe('other');
  });

  it('uses attached library files for a focused code review', async () => {
    const api = fakeApi({
      listArtifacts: vi.fn().mockResolvedValue([{ id: 'picked', type: 'source_code' }, { id: 'other', type: 'source_code' }]),
    });
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, sourceArtifactIds: ['picked'], documents: [], focus: 'Review totals', mode: 'code' },
      { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.createStaticSession).toHaveBeenCalledWith('saved', expect.objectContaining({ scopeMode: 'focused', artifactIds: ['picked'] }));
    expect(api.uploadArtifact).not.toHaveBeenCalled();
  });

  it('rejects an attached check from another project before starting work', async () => {
    const api = fakeApi();
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '/work/shop', createdAt: '', updatedAt: '' };
    const otherProject = { ...project, id: 'other' };
    const other = startCheck({ projectId: 'other', documents: [], focus: '', mode: 'code' }, { api: fakeApi(), projects: () => [otherProject] });
    await until(() => getCheck(other.id)?.phase === 'running');
    const check = startCheck({ projectId: project.id, referenceCheckIds: [other.id], documents: [], focus: '', mode: 'code' },
      { api, projects: () => [project] });
    expect(getCheck(check.id)).toMatchObject({ phase: 'failed', error: expect.stringContaining('no longer available for this project') });
    expect(api.importRepoArtifacts).not.toHaveBeenCalled();
    expect(api.createStaticSession).not.toHaveBeenCalled();
  });

  it('reuses a document saved to this project and uploads a copy when the draft changes project', async () => {
    const api = fakeApi();
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const other = { ...project, id: 'other' };
    const documents = [{ name: 'notes.md', base64: 'dGVzdA==', saved: { projectId: project.id, artifactId: 'a1' } }];
    const deps = { api, projects: () => [project, other] };
    const first = startCheck({ projectId: project.id, documents, focus: '', mode: 'code' }, deps);
    await until(() => getCheck(first.id)?.phase === 'running');
    expect(api.uploadArtifact).not.toHaveBeenCalled();
    const second = startCheck({ projectId: other.id, documents, focus: '', mode: 'code' }, deps);
    await until(() => getCheck(second.id)?.phase === 'running');
    expect(api.uploadArtifact).toHaveBeenCalledExactlyOnceWith(other.id, { fileName: 'notes.md', content: 'dGVzdA==', type: 'other' });
  });

  it('does not broaden a standards-only attachment into a full review', async () => {
    const api = fakeApi();
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, sourceArtifactIds: ['a2'], documents: [], focus: '', mode: 'code' },
      { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'failed');
    expect(getCheck(check.id)?.error).toContain('alongside coding standards');
    expect(api.createStaticSession).not.toHaveBeenCalled();
  });

  it('creates the project, adds documents, starts the review with the full scope and the browser tests', async () => {
    const api = fakeApi();
    const onProjectCreated = vi.fn();
    const check = startCheck({ folder: '/work/shop', documents: [{ name: 'requirements.md', base64: 'IyBSZXE=' }], focus: ' sign-in ', mode: 'both' }, { api, projects: () => [], onProjectCreated });
    expect(check.phase).toBe('preparing');
    await until(() => getCheck(check.id)?.phase === 'running');

    expect(api.createProject).toHaveBeenCalledWith('shop', '', '', [{ type: 'local-repository', path: '/work/shop' }]);
    expect(onProjectCreated).toHaveBeenCalled();
    expect(api.uploadArtifact).toHaveBeenCalledWith('p-new', { fileName: 'requirements.md', content: 'IyBSZXE=', type: 'requirement' });
    const payload = vi.mocked(api.createStaticSession).mock.calls[0][1];
    expect(payload).toMatchObject({ instructions: 'sign-in', scopeMode: 'full', artifactIds: ['a1', 'a2'], standardIds: [], requirementIds: ['req-1'] });
    expect(api.startAutoTest).toHaveBeenCalledWith('p-new', { folder: '/work/shop', startupPermission: 'auto' });
    expect(getCheck(check.id)).toMatchObject({ projectId: 'p-new', reviewId: 'review-1', autoTestId: 'auto-1', phase: 'running' });
  });

  it('sends the test focus as a full-check focus, never as a typed request that drops the fixed tests', async () => {
    const api = fakeApi();
    const check = startCheck({ folder: '/work/shop', documents: [], focus: 'sign-in', mode: 'browser', browserRequest: ' sign-in ' }, { api, projects: () => [] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.startAutoTest).toHaveBeenCalledWith('p-new', { folder: '/work/shop', startupPermission: 'auto', focus: 'sign-in' });
    expect(vi.mocked(api.startAutoTest).mock.calls[0][1]).not.toHaveProperty('request');
  });

  it('reuses the project for the same folder and refreshes its files', async () => {
    const api = fakeApi();
    const existing = { id: 'p-old', name: 'shop', description: '', workspacePath: '/work/shop/', createdAt: '', updatedAt: '' };
    const check = startCheck({ folder: '/work/shop', documents: [], focus: '', mode: 'code' }, { api, projects: () => [existing] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.importRepoArtifacts).toHaveBeenCalledWith('p-old', '/work/shop', true);
    expect(api.startAutoTest).not.toHaveBeenCalled();
    expect(getCheck(check.id)?.notes).toEqual(['1 file in the folder was not reviewed (unsupported type or too large): logo.png.']);
  });

  it('shows a saved full check during refresh and does not report excluded files as gaps', async () => {
    const api = fakeApi({
      importRepoArtifacts: vi.fn().mockResolvedValue({ imported: [], skipped: ['logo.png'], complete: true, failures: [] }),
    });
    const project = { id: 'saved', name: 'Shop', description: '', workspacePath: '/work/shop', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, documents: [], focus: '', mode: 'both' }, { api, projects: () => [project] });
    expect(getCheck(check.id)).toMatchObject({ projectId: project.id, phase: 'preparing' });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(getCheck(check.id)).toMatchObject({ reviewId: 'review-1', autoTestId: 'auto-1', notes: [] });
  });

  it('reports the actual import failure even when an earlier copy is available for review', async () => {
    const api = fakeApi({
      importRepoArtifacts: vi.fn().mockResolvedValue({
        imported: [], skipped: ['logo.png', 'src/checkout.ts'], complete: false,
        failures: [{ filePath: 'src/checkout.ts', reason: 'storage_upload_failed' }],
      }),
    });
    const project = { id: 'saved', name: 'Shop', description: '', workspacePath: '/work/shop', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, documents: [], focus: '', mode: 'both' }, { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(getCheck(check.id)?.notes).toEqual(['src/checkout.ts: the file could not be uploaded to project storage.']);
  });

  it('reviews a GitHub link only after its import is ready, and explains that browser tests need a folder', async () => {
    const api = fakeApi({ listConnectedSources: vi.fn().mockResolvedValue([{ provider: 'github', syncStatus: 'ready' }]) });
    const check = startCheck({ githubUrl: 'https://github.com/acme/shop', documents: [], focus: '', mode: 'both' }, { api, projects: () => [] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.createProject).toHaveBeenCalledWith('shop', '', '', [{ type: 'github', repoUrl: 'https://github.com/acme/shop' }]);
    expect(api.startAutoTest).not.toHaveBeenCalled();
    expect(getCheck(check.id)?.notes[0]).toMatch(/Browser tests did not run/);
  });

  it('checks an existing GitHub ref before reading the updated source selection', async () => {
    const project = { id: 'saved', name: 'Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const syncConnectedSource = vi.fn().mockResolvedValue({ run: { id: 'fixed-head', status: 'success' } });
    const api = fakeApi({ syncConnectedSource, listConnectedSources: vi.fn().mockResolvedValue([
      { id: 'repo', kind: 'github_repository', status: 'active', syncStatus: 'ready', remoteRevision: 'old' },
      { id: 'historical', kind: 'github_repository', status: 'active', selectedScope: { reviewSnapshot: true } },
    ]) });
    const check = startCheck({ projectId: project.id, documents: [], focus: 'Check the cart', mode: 'code' }, { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(syncConnectedSource).toHaveBeenCalledExactlyOnceWith(project.id, 'repo', expect.objectContaining({ maxPages: 1 }));
    expect(syncConnectedSource).toHaveBeenCalledBefore(vi.mocked(api.listArtifacts));
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.importRepoArtifacts).not.toHaveBeenCalled();
  });

  it('keeps stale GitHub sources out of a follow-up when the refresh fails', async () => {
    const project = { id: 'saved', name: 'Shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const api = fakeApi({
      listConnectedSources: vi.fn().mockResolvedValue([{ id: 'repo', kind: 'github_repository', status: 'active' }]),
      syncConnectedSource: vi.fn().mockResolvedValue({ run: { status: 'failure' } }),
    });
    const check = startCheck({ projectId: project.id, documents: [], focus: '', mode: 'code' }, { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'failed');
    expect(getCheck(check.id)?.error).toMatch(/GitHub source sync did not finish/);
    expect(api.createStaticSession).not.toHaveBeenCalled();
  });

  it('runs browser-only against the selected saved project when paths match', async () => {
    const api = fakeApi();
    const project = { id: 'saved', name: 'Saved Shop', description: '', workspacePath: '/work/shop', createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, documents: [], focus: '', mode: 'browser' }, {
      api, projects: () => [{ ...project, id: 'other' }, project],
    });
    expect(check.projectName).toBe('Saved Shop');
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.createStaticSession).not.toHaveBeenCalled();
    expect(api.startAutoTest).toHaveBeenCalledWith('saved', { folder: '/work/shop', startupPermission: 'auto' });
    expect(api.importRepoArtifacts).toHaveBeenCalledWith('saved', '/work/shop', true);
  });

  it('fails with a plain reason when nothing could start', async () => {
    const api = fakeApi({ listArtifacts: vi.fn().mockResolvedValue([]) });
    const check = startCheck({ folder: '/work/empty', documents: [], focus: '', mode: 'code' }, { api, projects: () => [] });
    await until(() => getCheck(check.id)?.phase === 'failed');
    expect(getCheck(check.id)?.error).toBe('No readable files were found in the project, so nothing could be reviewed.');
  });

  it('uses a populated managed folder for a project without a registered folder', async () => {
    const api = fakeApi();
    const project = { id: 'saved', name: 'Managed Shop', description: '', workspacePath: '',
      managedWorkspacePath: '/app-data/projects/account/saved', managedWorkspaceReady: true, createdAt: '', updatedAt: '' };
    const check = startCheck({ projectId: project.id, documents: [], focus: '', mode: 'browser' }, { api, projects: () => [project] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(api.startAutoTest).toHaveBeenCalledWith('saved', { folder: project.managedWorkspacePath, startupPermission: 'auto' });
  });

  it('keeps the review running when the browser tests cannot start', async () => {
    const api = fakeApi({ startAutoTest: vi.fn().mockRejectedValue(new Error('Auto test is busy')) });
    const check = startCheck({ folder: '/work/shop', documents: [], focus: '', mode: 'both' }, { api, projects: () => [] });
    await until(() => getCheck(check.id)?.phase === 'running');
    expect(getCheck(check.id)).toMatchObject({ reviewId: 'review-1', mode: 'code', requestedMode: 'both', phase: 'running' });
    expect(getCheck(check.id)?.notes[0]).toMatch(/^Browser tests did not start/);
  });
});
