import { describe, expect, it } from 'vitest';
import type { SourceHttpClient } from '../../src/integrations/http.js';
import { GitHubConnectedSourceAdapter } from '../../src/integrations/providers/github.js';
import type { ConnectedSource, IntegrationCredential } from '../../src/integrations/types.js';

const credentials: IntegrationCredential = { accessToken: 'fake-token', refreshToken: null, expiresAt: null, scopes: 'read' };

const source: ConnectedSource = {
  id: 'source-1', projectId: 'project-1', integrationId: 'integration-1', provider: 'github', kind: 'github_repository',
  remoteId: 'acme/demo', remoteUrl: 'https://github.com/acme/demo', name: 'acme/demo', selectedScope: { branch: 'main' },
  remoteRevision: null, syncCursor: null, status: 'active', syncStatus: 'idle', lastSyncedAt: null, lastSuccessfulSyncAt: null,
  lastError: null, createdAt: '2026-09-21T00:00:00.000Z', updatedAt: '2026-09-21T00:00:00.000Z',
};

class FakeHttp implements SourceHttpClient {
  calls: Array<{ url: string; init?: RequestInit }> = [];
  constructor(private readonly replies: Response[]) {}
  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    this.calls.push({ url: String(input), init });
    const response = this.replies.shift();
    if (!response) throw new Error(`Unexpected HTTP request: ${String(input)}`);
    return response;
  }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('connected source provider adapters', () => {
  it('does not treat a partially imported revision as a complete matching commit', () => {
    const adapter = new GitHubConnectedSourceAdapter();
    const partial = { ...source, remoteRevision: 'new-commit', lastSuccessfulSyncAt: '2026-10-19T12:00:00Z', syncCursor: { treeSha: 'new-tree', offset: 40 } };
    expect(adapter.isSourceRevisionUnchanged(partial, { remoteRevision: 'new-commit', cursor: null })).toBe(false);
  });
  it('imports strict UTF-8 text regardless of extension and reports binary candidates as unsupported', async () => {
    const paths = ['test/fixtures/.hidden', 'test/fixtures/foo bar', 'LICENSE', '.eslintrc', 'folder.with.dots/README', 'src/contract.sol', 'fixtures/custom.lang', 'binary', 'binary-control.bin', 'manual.pdf', 'archive.zip'];
    const contents = new Map<string, Uint8Array>([
      ['binary', new Uint8Array([0, 255, 0])],
      ['binary-control.bin', new Uint8Array([1, 2, 3, 4])],
      ['manual.pdf', new TextEncoder().encode('%PDF-1.7\nnot extracted')],
      ['archive.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
      ['src/contract.sol', new TextEncoder().encode('pragma solidity ^0.8.0;\ncontract Escrow {}\n')],
      ['fixtures/custom.lang', new TextEncoder().encode('func main() { return "café"; }\n')],
    ]);
    const http = new FakeHttp([
      json({ sha: 'commit-fixtures' }), json({ tree: { sha: 'tree-fixtures' } }),
      json({ tree: paths.map((path, i) => ({ path, type: 'blob', sha: `blob-${i}` })) }),
      ...paths.map(path => json({ content: Buffer.from(contents.get(path) ?? new TextEncoder().encode(`Text for ${path}`)).toString('base64'), encoding: 'base64' })),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });
    const snapshot = await adapter.prepareSync(credentials, source);
    const page = await adapter.listItems(credentials, source, snapshot, snapshot.cursor);
    expect(page.items.map(item => item.path)).toEqual(paths);
    const byPath = new Map(page.items.map(item => [item.path, item]));
    expect(byPath.get('src/contract.sol')).toMatchObject({ mimeType: 'text/plain' });
    expect(byPath.get('src/contract.sol')).not.toHaveProperty('status');
    expect(Buffer.from(byPath.get('src/contract.sol')!.content)).toEqual(Buffer.from(contents.get('src/contract.sol')!));
    expect(Buffer.from(byPath.get('fixtures/custom.lang')!.content)).toEqual(Buffer.from(contents.get('fixtures/custom.lang')!));
    for (const path of ['binary', 'binary-control.bin', 'manual.pdf', 'archive.zip']) {
      expect(byPath.get(path)).toMatchObject({ status: 'unsupported', content: new Uint8Array() });
    }
    expect(page.completeSnapshot).toBe(true);
  });

  it('keeps GitHub blob inventory and size checks bounded for unsupported extensions', async () => {
    const http = new FakeHttp([
      json({ sha: 'commit-size' }), json({ tree: { sha: 'tree-size' } }),
      json({ tree: [
        { path: 'large.unknown', type: 'blob', sha: 'blob-large', size: 6 },
        { path: 'lying-size.unknown', type: 'blob', sha: 'blob-lying', size: 1 },
        { path: 'small.unknown', type: 'blob', sha: 'blob-small', size: 1 },
      ] }),
      json({ content: Buffer.from('abcdef').toString('base64'), encoding: 'base64' }),
      json({ content: Buffer.from('x').toString('base64'), encoding: 'base64' }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http, maxFileBytes: 5, pageSize: 3 });
    const snapshot = await adapter.prepareSync(credentials, source);
    const page = await adapter.listItems(credentials, source, snapshot, snapshot.cursor);

    expect(page.items.map(item => [item.path, item.status ?? 'available'])).toEqual([
      ['large.unknown', 'unsupported'], ['lying-size.unknown', 'unsupported'], ['small.unknown', 'available'],
    ]);
    expect(http.calls.filter(call => new URL(call.url).pathname.includes('/git/blobs/')).map(call => new URL(call.url).pathname)).toEqual([
      '/repos/acme/demo/git/blobs/blob-lying', '/repos/acme/demo/git/blobs/blob-small',
    ]);
    expect(page.completeSnapshot).toBe(true);
  });

  it('does not reinterpret unknown or malformed GitHub blob encodings as UTF-8 text', async () => {
    const http = new FakeHttp([
      json({ sha: 'commit-encoding' }), json({ tree: { sha: 'tree-encoding' } }),
      json({ tree: [
        { path: 'opaque.custom', type: 'blob', sha: 'blob-opaque', size: 8 },
        { path: 'malformed.custom', type: 'blob', sha: 'blob-malformed', size: 1 },
      ] }),
      json({ content: 'looks like text', encoding: 'none', size: 15 }),
      json({ content: 'YQ==!', encoding: 'base64', size: 1 }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });
    const snapshot = await adapter.prepareSync(credentials, source);
    const page = await adapter.listItems(credentials, source, snapshot, snapshot.cursor);

    expect(page.items.map(item => item.status)).toEqual(['unsupported', 'unsupported']);
    expect(page.items[0]?.error).toContain('supported blob encoding');
    expect(page.items[1]?.error).toContain('invalid blob encoding');
    expect(page.items.every(item => item.content.length === 0)).toBe(true);
  });
  it('lists commits for the chosen branch and resolves a pinned revision by exact SHA', async () => {
    const sha = 'a'.repeat(40);
    const http = new FakeHttp([
      json([{ sha, commit: { message: 'Fix checkout\n\nDetails' } }]),
      json({ sha }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });
    await expect(adapter.browse(credentials, { remoteId: source.remoteId, branch: 'feature/checkout' })).resolves.toMatchObject({
      items: [{ id: sha, kind: 'commit', name: 'Fix checkout' }],
    });
    await expect(adapter.prepareSync(credentials, { ...source, remoteId: `${source.remoteId}@${sha}` })).resolves.toMatchObject({ remoteRevision: sha });
  });

  it('browses GitHub repositories and imports a text blob with commit and path provenance', async () => {
    const http = new FakeHttp([
      json([{ id: 1, full_name: 'acme/demo', name: 'demo', html_url: 'https://github.com/acme/demo', default_branch: 'main', private: true }]),
      json({ sha: 'commit-a' }),
      json({ tree: { sha: 'tree-a' } }),
      json({ tree: [{ path: 'src/app.ts', type: 'blob', mode: '100644', sha: 'blob-a', size: 5, url: 'https://api.github.com/blobs/blob-a' }] }),
      json({ content: Buffer.from('const x').toString('base64'), encoding: 'base64', size: 7 }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });

    const browse = await adapter.browse(credentials);
    expect(browse.items[0]).toMatchObject({ id: 'acme/demo', kind: 'repository', metadata: { private: true, defaultBranch: 'main' } });
    const snapshot = await adapter.prepareSync(credentials, source);
    const page = await adapter.listItems(credentials, source, snapshot, snapshot.cursor);
    expect(page.items[0]).toMatchObject({ remoteId: 'src/app.ts', path: 'src/app.ts', revision: 'blob-a', metadata: { commitSha: 'commit-a', remotePath: 'src/app.ts', blobSha: 'blob-a' } });
    expect(Buffer.from(page.items[0]!.content).toString('utf8')).toBe('const x');
    expect(http.calls[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer fake-token' });
  });

  it('checks the remote commit without fetching a tree or content', async () => {
    const http = new FakeHttp([
      json({ sha: 'commit-a' }),
      json({ sha: 'commit-a', tree: { sha: 'tree-a' } }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });

    await expect(adapter.prepareSync(credentials, source)).resolves.toEqual({ remoteRevision: 'commit-a', cursor: { commitSha: 'commit-a', offset: 0, branch: 'main' } });
    expect(http.calls.map(call => new URL(call.url).pathname)).toEqual(['/repos/acme/demo/commits/main']);
  });

  it('checks the selected pull-request head without fetching its tree or branch', async () => {
    const http = new FakeHttp([json({ head: { sha: 'pr-head' } })]);
    const adapter = new GitHubConnectedSourceAdapter({ http });
    await expect(adapter.prepareSync(credentials, { ...source, selectedScope: { pullRequestNumber: 42 } })).resolves.toMatchObject({ remoteRevision: 'pr-head' });
    expect(http.calls.map(call => new URL(call.url).pathname)).toEqual(['/repos/acme/demo/pulls/42']);
  });

  it('resumes an older pinned tree after restart without checking a moving head mid-import', async () => {
    const tree = [{ path: 'a.ts', type: 'blob', sha: 'blob-a' }, { path: 'b.ts', type: 'blob', sha: 'blob-b' }];
    const http = new FakeHttp([json({ sha: 'old-head' }), json({ tree: { sha: 'old-tree' }, message: 'Fix checkout\n\nLong description' }), json({ tree }), json({ content: 'a', encoding: 'utf8' })]);
    const adapter = new GitHubConnectedSourceAdapter({ http, pageSize: 1 });
    const snapshot = await adapter.prepareSync(credentials, source);
    const first = await adapter.listItems(credentials, source, snapshot, snapshot.cursor);
    expect(first.done).toBe(false);
    const restartHttp = new FakeHttp([json({ tree }), json({ content: 'b', encoding: 'utf8' })]);
    const restarted = new GitHubConnectedSourceAdapter({ http: restartHttp, pageSize: 1 });
    const next = await restarted.listItems(credentials, source, snapshot, first.nextCursor);
    expect(next.done).toBe(true);
    expect(next.items[0]).toMatchObject({ path: 'b.ts', metadata: { commitSha: 'old-head', branch: 'main', commitSubject: 'Fix checkout' } });
    expect(restartHttp.calls.map(call => new URL(call.url).pathname)).toEqual(['/repos/acme/demo/git/trees/old-tree', '/repos/acme/demo/git/blobs/blob-b']);
  });

  it('resolves the repository default branch when a GitHub project source has no selected branch', async () => {
    const http = new FakeHttp([
      json({ default_branch: 'develop' }),
      json({ sha: 'commit-develop' }),
      json({ sha: 'commit-develop', tree: { sha: 'tree-develop' } }),
    ]);
    const adapter = new GitHubConnectedSourceAdapter({ http });

    await expect(adapter.prepareSync(credentials, { ...source, selectedScope: {} })).resolves.toEqual({
      remoteRevision: 'commit-develop', cursor: { commitSha: 'commit-develop', offset: 0, branch: 'develop' },
    });
    expect(new URL(http.calls[0]!.url).pathname).toBe('/repos/acme/demo');
    expect(new URL(http.calls[1]!.url).pathname).toBe('/repos/acme/demo/commits/develop');
  });

});
