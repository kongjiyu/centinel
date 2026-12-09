import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUPPORTED_PROVIDERS, buildAuthorizeUrl, redirectUri } from '../../src/integrations/oauthConfig.js';

const originalEnv = { ...process.env };

describe('OAuth provider configuration', () => {
  beforeEach(() => {
    process.env = {
      ...originalEnv,
      OAUTH_CALLBACK_BASE_URL: 'http://localhost:37701',
      GITHUB_REPO_CLIENT_ID: 'github-repo-client',
      GITHUB_REPO_CLIENT_SECRET: 'github-repo-secret',
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('offers GitHub as the only connected source', () => {
    expect(SUPPORTED_PROVIDERS).toEqual(['github']);
  });

  it('builds the GitHub callback and authorization URLs without secrets', () => {
    expect(redirectUri('github')).toBe('http://localhost:37701/integrations/github/callback');
    const url = buildAuthorizeUrl('github', 'state-token');
    expect(new URL(url).hostname).toBe('github.com');
    expect(url).toContain('state=state-token');
    expect(url).not.toContain('client_secret');
    expect(url).not.toContain('github-repo-secret');
  });

  it('fails early with the missing variable names for the browser redirect flow', () => {
    delete process.env.GITHUB_REPO_CLIENT_SECRET;
    expect(() => buildAuthorizeUrl('github', 'state-token')).toThrow('GITHUB_REPO_CLIENT_SECRET');
  });
});
