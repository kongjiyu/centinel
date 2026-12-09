import { getOAuthCallbackBaseUrl } from '../config.js';

// Google Drive and Slack connections were removed on 9 December 2026; GitHub is the only connected source.
export type IntegrationProvider = 'github';
export const SUPPORTED_PROVIDERS: IntegrationProvider[] = ['github'];

export type OAuthTokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  scopes: string;
};

export type OAuthIdentity = { accountId: string; accountLabel: string };

async function providerFetch(provider: string, operation: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    // Keep the provider response useful without leaking authorization codes or tokens.
    console.warn(`[oauth] ${provider} ${operation} request failed`, error);
    throw new Error(`${provider} ${operation} could not reach the provider. Check your internet connection and try again.`);
  }
}

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

export function redirectUri(provider: IntegrationProvider): string {
  return `${getOAuthCallbackBaseUrl().replace(/\/$/, '')}/integrations/${provider}/callback`;
}

function requireEnv(...names: string[]): string[] {
  const missing = names.filter(name => !env(name));
  if (missing.length > 0) throw new Error(`OAuth provider is not configured. Set: ${missing.join(', ')}`);
  return names.map(name => env(name)!);
}

/**
 * Public client ID of Centinel's GitHub OAuth App (Device Flow enabled). A client ID
 * is not a secret: GitHub shows it in every authorization URL. Installed apps carry no
 * client secret, so they connect repositories through the device flow with this ID.
 */
export const DEFAULT_GITHUB_DEVICE_CLIENT_ID = 'Ov23li4SVVOYJkF4STjn';
export const GITHUB_REPOSITORY_SCOPES = 'repo read:user';

/** Browser redirect when this machine holds the client secret (development); device flow otherwise. */
export function githubAuthMode(): 'web' | 'device' {
  return env('GITHUB_REPO_CLIENT_ID') && env('GITHUB_REPO_CLIENT_SECRET') ? 'web' : 'device';
}

export function githubDeviceClientId(): string {
  return githubAuthMode() === 'device' ? env('GITHUB_REPO_CLIENT_ID') ?? DEFAULT_GITHUB_DEVICE_CLIENT_ID : env('GITHUB_REPO_CLIENT_ID')!;
}

export type GitHubDeviceCode = { deviceCode: string; userCode: string; verificationUri: string; expiresIn: number; interval: number };

export async function requestGitHubDeviceCode(clientId = githubDeviceClientId()): Promise<GitHubDeviceCode> {
  const response = await providerFetch('GitHub', 'device authorization', 'https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope: GITHUB_REPOSITORY_SCOPES }).toString(),
  });
  const body = await response.json().catch(() => ({})) as { device_code?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number; error?: string };
  if (!response.ok || !body.device_code || !body.user_code) {
    throw new Error(body.error === 'device_flow_disabled'
      ? 'GitHub repository access is not available: device sign-in is turned off for Centinel\'s GitHub app.'
      : `GitHub device authorization failed${body.error ? `: ${body.error}` : ` (HTTP ${response.status}).`}`);
  }
  const verificationUri = body.verification_uri && /^https:\/\/github\.com\//.test(body.verification_uri) ? body.verification_uri : 'https://github.com/login/device';
  return { deviceCode: body.device_code, userCode: body.user_code, verificationUri, expiresIn: body.expires_in ?? 900, interval: body.interval ?? 5 };
}

export type GitHubDevicePoll =
  | { kind: 'token'; tokens: OAuthTokens }
  | { kind: 'pending' }
  | { kind: 'slow_down'; interval: number | null }
  | { kind: 'expired' }
  | { kind: 'denied' }
  | { kind: 'failed'; error: string };

export async function pollGitHubDeviceToken(deviceCode: string, clientId = githubDeviceClientId()): Promise<GitHubDevicePoll> {
  const response = await providerFetch('GitHub', 'device token', 'https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).toString(),
  });
  const body = await response.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; interval?: number };
  if (body.access_token) {
    return { kind: 'token', tokens: { accessToken: body.access_token, refreshToken: body.refresh_token ?? null, expiresAt: body.expires_in ? new Date(Date.now() + body.expires_in * 1000).toISOString() : null, scopes: body.scope ?? GITHUB_REPOSITORY_SCOPES } };
  }
  if (body.error === 'authorization_pending') return { kind: 'pending' };
  if (body.error === 'slow_down') return { kind: 'slow_down', interval: typeof body.interval === 'number' ? body.interval : null };
  if (body.error === 'expired_token') return { kind: 'expired' };
  if (body.error === 'access_denied') return { kind: 'denied' };
  return { kind: 'failed', error: body.error ?? `HTTP ${response.status}` };
}

export function assertProviderConfigured(_provider: IntegrationProvider): void {
  // GitHub falls back to device flow when this machine has no client secret.
}

export function buildAuthorizeUrl(provider: IntegrationProvider, state: string): string {
  assertProviderConfigured(provider);
  const redirect = redirectUri(provider);
  const [clientId] = requireEnv('GITHUB_REPO_CLIENT_ID', 'GITHUB_REPO_CLIENT_SECRET');
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope: 'repo read:user', state, allow_signup: 'false' });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

export async function exchangeCode(provider: IntegrationProvider, code: string): Promise<OAuthTokens> {
  assertProviderConfigured(provider);
  const redirect = redirectUri(provider);
  const [clientId, clientSecret] = requireEnv('GITHUB_REPO_CLIENT_ID', 'GITHUB_REPO_CLIENT_SECRET');
  const response = await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirect }) });
  if (!response.ok) throw new Error(`GitHub OAuth exchange failed (HTTP ${response.status}).`);
  const body = await response.json() as { access_token?: string; scope?: string; error?: string };
  if (!body.access_token) throw new Error(`GitHub OAuth exchange failed${body.error ? `: ${body.error}` : '.'}`);
  return { accessToken: body.access_token, refreshToken: null, expiresAt: null, scopes: body.scope ?? 'repo read:user' };
}

export async function fetchIdentity(_provider: IntegrationProvider, accessToken: string): Promise<OAuthIdentity> {
  const response = await fetch('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${accessToken}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Centinel' } });
  if (!response.ok) throw new Error('GitHub identity lookup failed.');
  const body = await response.json() as { id?: number; login?: string; name?: string };
  return { accountId: body.id ? String(body.id) : body.login ?? 'github-user', accountLabel: body.login ? `@${body.login}` : body.name ?? 'GitHub user' };
}
