import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, prepareWorkspaceSidecar, waitForSidecar } from './client';
import { refreshSupabaseSession } from '../auth/supabaseAuth';
import { invoke } from '@tauri-apps/api/tauri';

vi.mock('../auth/supabaseAuth', () => ({ refreshSupabaseSession: vi.fn().mockResolvedValue(null) }));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

const unauthenticated = () => new Response(JSON.stringify({
  error: 'Your session is missing or expired. Sign in again.',
  code: 'unauthenticated',
}), { status: 401, headers: { 'Content-Type': 'application/json' } });

describe('sidecar authentication response handling', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shares desktop recovery across failed reads and retries each read once', async () => {
    vi.stubGlobal('__TAURI_IPC__', vi.fn());
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('{"status":"ok"}'))
      .mockImplementation(async () => new Response('[]'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(Promise.all([api.projects(), api.project('project-1')])).resolves.toEqual([[], []]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('ensure_sidecar');
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/projects', '/projects/project-1', '/health', '/projects', '/projects/project-1',
    ]);
  });

  it('never replays a Review action after a transport failure', async () => {
    vi.mocked(invoke).mockClear();
    vi.stubGlobal('__TAURI_IPC__', vi.fn());
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.cancelStaticSession('project-1', 'review-1')).rejects.toThrow('Failed to fetch');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not expire the local session for a Supabase time-validation error', async () => {
    const onExpired = vi.fn();
    window.addEventListener('centinel:auth-expired', onExpired);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Supabase rejected the session timestamp. Check the device date and time, then retry.',
      code: 'supabase_jwt_future',
    }), { status: 503, headers: { 'Content-Type': 'application/json' } })));

    await expect(api.projects()).rejects.toMatchObject({ status: 503, code: 'supabase_jwt_future' });
    expect(onExpired).not.toHaveBeenCalled();
    window.removeEventListener('centinel:auth-expired', onExpired);
  });

  it('expires the local session only for an explicit unauthenticated response', async () => {
    const onExpired = vi.fn();
    window.addEventListener('centinel:auth-expired', onExpired);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Your session is missing or expired. Sign in again.',
      code: 'unauthenticated',
    }), { status: 401, headers: { 'Content-Type': 'application/json' } })));

    await expect(api.projects()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(onExpired).toHaveBeenCalledTimes(1);
    window.removeEventListener('centinel:auth-expired', onExpired);
  });

  it('waits for the local service to start instead of failing the first load', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(waitForSidecar(10_000, sleep)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(call => call[0])).toEqual([250, 500]);
  });

  it('waits longer for a cold desktop launch than for a failed workspace read', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('__TAURI_IPC__', vi.fn());
    vi.mocked(invoke).mockClear();
    const readyAt = Date.now() + 8_000;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (Date.now() < readyAt) throw new TypeError('Connection refused');
      return new Response('{"status":"ok"}');
    }));

    const ready = prepareWorkspaceSidecar();
    await vi.advanceTimersByTimeAsync(9_000);
    await expect(ready).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('ensure_sidecar');
  });

  it('gives up after the timeout so the error screen can offer Retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    await expect(waitForSidecar(0, vi.fn().mockResolvedValue(undefined))).resolves.toBe(false);
  });

  it('renews an expired session once and retries instead of signing out', async () => {
    const onExpired = vi.fn();
    window.addEventListener('centinel:auth-expired', onExpired);
    sessionStorage.setItem('centinel:supabase-access-token', 'expired-token');
    vi.mocked(refreshSupabaseSession).mockImplementationOnce(async () => {
      sessionStorage.setItem('centinel:supabase-access-token', 'fresh-token');
      return {} as Awaited<ReturnType<typeof refreshSupabaseSession>>;
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(unauthenticated())
      .mockResolvedValueOnce(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.projects()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer fresh-token');
    expect(onExpired).not.toHaveBeenCalled();
    window.removeEventListener('centinel:auth-expired', onExpired);
  });

  it('ends the session when the retried request is still unauthenticated', async () => {
    const onExpired = vi.fn();
    window.addEventListener('centinel:auth-expired', onExpired);
    vi.mocked(refreshSupabaseSession).mockResolvedValueOnce({} as Awaited<ReturnType<typeof refreshSupabaseSession>>);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(unauthenticated()).mockResolvedValueOnce(unauthenticated()));

    await expect(api.projects()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(onExpired).toHaveBeenCalledTimes(1);
    window.removeEventListener('centinel:auth-expired', onExpired);
  });

  it('shares simultaneous reads but performs a fresh read after completion', async () => {
    let finish!: (value: Response) => void;
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const first = api.projects();
    const second = api.projects();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish(new Response('[{"id":"project"}]', { status: 200 }));
    expect(await first).toEqual(await second);
    await expect(api.projects()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out and aborts a stalled shared GET, then permits a fresh read', async () => {
    vi.useFakeTimers();
    let firstSignal: AbortSignal | undefined;
    let calls = 0;
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      calls++;
      if (calls === 1) {
        firstSignal = init?.signal ?? undefined;
        return new Promise(() => undefined);
      }
      return Promise.resolve(new Response('[]', { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const onExpired = vi.fn();
    window.addEventListener('centinel:auth-expired', onExpired);
    try {
      const first = api.projects();
      const second = api.projects();
      expect(second).toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(30_000);
      await expect(first).rejects.toMatchObject({ status: 504, code: 'request_timeout' });
      await expect(second).rejects.toMatchObject({ status: 504, code: 'request_timeout' });
      expect(firstSignal?.aborted).toBe(true);
      expect(onExpired).not.toHaveBeenCalled();

      await expect(api.projects()).resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('centinel:auth-expired', onExpired);
    }
  });

  it('bounds a GET whose response body never finishes', async () => {
    vi.useFakeTimers();
    let firstSignal: AbortSignal | undefined;
    let calls = 0;
    const hangingResponse = { ok: true, status: 200, json: () => new Promise(() => undefined) } as Response;
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      calls++;
      if (calls === 1) {
        firstSignal = init?.signal ?? undefined;
        return Promise.resolve(hangingResponse);
      }
      return Promise.resolve(new Response('[]', { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = api.projects();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(pending).rejects.toMatchObject({ status: 504, code: 'request_timeout' });
    expect(firstSignal?.aborted).toBe(true);
    await expect(api.projects()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('clears the GET deadline after a successful response', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.projects()).resolves.toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not apply the ordinary GET deadline to writes', async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('DELETE');
      return new Promise<Response>(resolve => { finish = resolve; });
    });
    vi.stubGlobal('fetch', fetchMock);

    let settled = false;
    const write = api.deleteProject('one').then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    finish(new Response('{"ok":true}', { status: 200 }));
    await write;
    expect(settled).toBe(true);
  });

  it('never shares a pending read across a sign-in/token change', async () => {
    let finish!: (value: Response) => void;
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(new Response('[{"id":"second-account"}]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    sessionStorage.setItem('centinel:supabase-access-token', 'account-one');
    const first = api.projects();
    sessionStorage.setItem('centinel:supabase-access-token', 'account-two');
    expect(await api.projects()).toEqual([{ id: 'second-account' }]);
    finish(new Response('[{"id":"first-account"}]', { status: 200 }));
    expect(await first).toEqual([{ id: 'first-account' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('releases failed reads for retry and never coalesces writes', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('Offline'))
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.projects()).rejects.toThrow('Offline');
    await api.projects();
    await Promise.all([api.deleteProject('one'), api.deleteProject('one')]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('requests lightweight presence and Review summary views only when selected', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => new Response(url.includes('view=presence') ? '{"hasSources":true}' : '[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.getSourcePresence('project');
    await api.listStaticSessions('project', { summary: true });
    await api.listStaticSessions('project');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      expect.stringContaining('/projects/project/artifacts?view=presence'),
      expect.stringContaining('/projects/project/static-sessions?view=summary'),
      expect.stringMatching(/\/projects\/project\/static-sessions$/),
    ]);
  });

  it('requests all owner-scoped Review usage kinds for one project session', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ totals: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, calls: 0 }, byGroup: [], recent: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.getReviewModelUsage('project one', 'review/one');
    const url = new URL(fetchMock.mock.calls[0][0] as string, window.location.href);
    expect(url.pathname).toBe('/settings/ai/usage');
    expect(url.searchParams.get('callKind')).toBe('review');
    expect(url.searchParams.get('projectId')).toBe('project one');
    expect(url.searchParams.get('sessionId')).toBe('review/one');
    expect(url.searchParams.has('scope')).toBe(false);
  });

  it('requires a compatible sidecar instead of treating a legacy inventory as missing sources', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('[{"id":"source"}]', { status: 200 })));
    await expect(api.getSourcePresence('project')).rejects.toMatchObject({ code: 'sidecar_update_required' });
  });

  it('authenticates embedding catalog reads and preserves embedding provider selection on save', async () => {
    sessionStorage.setItem('centinel:supabase-access-token', 'test-owner-token');
    const fetchMock = vi.fn().mockImplementation(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.embeddingModels();
    expect(fetchMock.mock.calls[0][0]).toContain('/settings/ai/embedding/models');
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer test-owner-token');
    await api.updateAiSetting('embedding', { provider: 'custom', apiFormat: 'openai-compatible', embeddingProvider: 'voyage',
      model: 'voyage-4-lite', baseUrl: 'https://api.voyageai.com/v1', apiKey: 'test-only-key' });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ embeddingProvider: 'voyage', model: 'voyage-4-lite' });
  });

  it('preserves deliberate embedding diagnostic failures and usage warnings', async () => {
    const result = { status: 'fail', code: 'credits_exhausted', message: 'The provider has insufficient credits.', hint: 'Usage could not be recorded.' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(result), { status: 200 })));
    await expect(api.testAiProvider('embedding')).resolves.toEqual(result);
  });
});
