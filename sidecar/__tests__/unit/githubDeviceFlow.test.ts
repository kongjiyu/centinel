import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const upserts: Array<{ bearer: string; row: Record<string, unknown> }> = [];

vi.mock('../../src/supabase.js', () => ({
  requireSupabaseClient: (bearer: string) => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => { upserts.push({ bearer, row }); return { error: null }; },
      select: () => ({
        eq: () => ({
          order: async () => ({
            data: upserts.length ? [{ id: 'i1', provider: 'github', account_label: '@octocat', account_id: '1', scopes: 'repo read:user', expires_at: null, status: 'connected', created_at: 'now', updated_at: 'now' }] : [],
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

const {
  adoptIntegrationBearer, deviceAuthorizationStatus, pollDeviceOnce,
  registerPendingDeviceForTest, resetPendingDevicesForTest, startIntegrationOAuth,
} = await import('../../src/integrations.js');
const { githubAuthMode, pollGitHubDeviceToken, requestGitHubDeviceCode, DEFAULT_GITHUB_DEVICE_CLIENT_ID } = await import('../../src/integrations/oauthConfig.js');

const originalEnv = { ...process.env };
const STATE = 'a'.repeat(48);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('GitHub device flow', () => {
  beforeEach(() => {
    process.env = { ...originalEnv, CENTINEL_TOKEN_ENCRYPTION_KEY: 'k'.repeat(32) };
    delete process.env.GITHUB_REPO_CLIENT_ID;
    delete process.env.GITHUB_REPO_CLIENT_SECRET;
    upserts.length = 0;
  });

  afterEach(() => {
    resetPendingDevicesForTest();
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the browser redirect only when this machine holds the client secret', () => {
    expect(githubAuthMode()).toBe('device');
    process.env.GITHUB_REPO_CLIENT_ID = 'id';
    expect(githubAuthMode()).toBe('device');
    process.env.GITHUB_REPO_CLIENT_SECRET = 'secret';
    expect(githubAuthMode()).toBe('web');
  });

  it('requests a device code with the public client ID and no secret', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }));
    vi.stubGlobal('fetch', fetchMock);
    const code = await requestGitHubDeviceCode();
    expect(code).toEqual({ deviceCode: 'dc', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 });
    const body = String(fetchMock.mock.calls[0][1].body);
    expect(body).toContain(`client_id=${DEFAULT_GITHUB_DEVICE_CLIENT_ID}`);
    expect(body).not.toContain('client_secret');
  });

  it('never follows a verification address outside github.com', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ device_code: 'dc', user_code: 'C', verification_uri: 'https://evil.example/device' })));
    expect((await requestGitHubDeviceCode()).verificationUri).toBe('https://github.com/login/device');
  });

  it('explains a disabled device flow', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'device_flow_disabled' }, 400)));
    await expect(requestGitHubDeviceCode()).rejects.toThrow('device sign-in is turned off');
  });

  it('maps GitHub token poll answers', async () => {
    for (const [error, kind] of [['authorization_pending', 'pending'], ['slow_down', 'slow_down'], ['expired_token', 'expired'], ['access_denied', 'denied'], ['bad_verification_code', 'failed']] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error })));
      expect((await pollGitHubDeviceToken('dc')).kind).toBe(kind);
    }
  });

  it('starts a device flow and reports it as pending to its owner only', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ device_code: 'dc', user_code: 'WXYZ-9876', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 })));
    const result = await startIntegrationOAuth('github', 'owner-1', 'bearer-1');
    expect(result.userCode).toBe('WXYZ-9876');
    expect(result.authorizeUrl).toBe('https://github.com/login/device');
    expect(deviceAuthorizationStatus(result.state, 'owner-1')).toEqual({ status: 'pending', message: null });
    expect(deviceAuthorizationStatus(result.state, 'owner-2')).toBeNull();
  });

  it('keeps waiting while GitHub says pending and slows down when asked', async () => {
    vi.useFakeTimers();
    const entry = registerPendingDeviceForTest(STATE, { ownerId: 'o', accessToken: 'b', deviceCode: 'dc' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'authorization_pending' })));
    await pollDeviceOnce(entry);
    expect(entry.status).toBe('pending');
    expect(entry.timer).not.toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'slow_down', interval: 15 })));
    await pollDeviceOnce(entry);
    expect(entry.intervalMs).toBe(15_000);
  });

  it('stops on denial or expiry with a plain message', async () => {
    const denied = registerPendingDeviceForTest(STATE, { ownerId: 'o', accessToken: 'b', deviceCode: 'dc' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'access_denied' })));
    await pollDeviceOnce(denied);
    expect(deviceAuthorizationStatus(STATE, 'o')).toEqual({ status: 'denied', message: 'GitHub access was not granted.' });

    const late = registerPendingDeviceForTest('b'.repeat(48), { ownerId: 'o', accessToken: 'b', deviceCode: 'dc', expiresAt: Date.now() - 1 });
    await pollDeviceOnce(late);
    expect(late.status).toBe('expired');
  });

  it('saves the encrypted token with the owner\'s newest bearer once access is granted', async () => {
    const entry = registerPendingDeviceForTest(STATE, { ownerId: 'o', accessToken: 'old-bearer', deviceCode: 'dc' });
    adoptIntegrationBearer('o', 'new-bearer');
    adoptIntegrationBearer('someone-else', 'other-bearer');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('api.github.com/user')
      ? jsonResponse({ id: 1, login: 'octocat' })
      : jsonResponse({ access_token: 'gho_secret', scope: 'repo,read:user' })));
    await pollDeviceOnce(entry);
    expect(deviceAuthorizationStatus(STATE, 'o')).toEqual({ status: 'connected', message: 'Connected as @octocat.' });
    expect(upserts).toHaveLength(1);
    expect(upserts[0].bearer).toBe('new-bearer');
    expect(upserts[0].row).toMatchObject({ owner_id: 'o', provider: 'github', account_label: '@octocat', status: 'connected' });
    expect(String(upserts[0].row.token_reference)).not.toContain('gho_secret');
  });
});
