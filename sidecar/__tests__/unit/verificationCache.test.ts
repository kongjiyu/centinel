import { describe, expect, it, vi } from 'vitest';
import type { User } from '@supabase/supabase-js';
import { AuthGateway } from '../../src/auth/gateway.js';
import { cachedProjectMember, cachedVerifiedUser, forgetProjectMembership, rememberProjectMember, rememberVerifiedUser } from '../../src/auth/verificationCache.js';

const token = (exp: number) => `h.${Buffer.from(JSON.stringify({ sub: 'u1', exp, iat: 1 })).toString('base64url')}.s`;
const user = { id: 'u1' } as User;

describe('sign-in and membership caches (Supabase egress, 7 Dec 2026)', () => {
  it('remembers a verified token for at most a minute and never past its expiry', () => {
    const now = 1_000_000_000_000;
    const long = token(now / 1000 + 3600);
    rememberVerifiedUser(long, user, now);
    expect(cachedVerifiedUser(long, now + 59_000)).toBe(user);
    expect(cachedVerifiedUser(long, now + 61_000)).toBeUndefined();
    const short = token(now / 1000 + 10);
    rememberVerifiedUser(short, user, now);
    expect(cachedVerifiedUser(short, now + 11_000)).toBeUndefined();
    expect(cachedVerifiedUser(token(now / 1000 + 3600) + 'x', now)).toBeUndefined();
  });

  it('remembers confirmed membership only, per user and project, and forgets a deleted project', () => {
    rememberProjectMember('u1', 'p1', 0);
    expect(cachedProjectMember('u1', 'p1', 1000)).toBe(true);
    expect(cachedProjectMember('u2', 'p1', 1000)).toBe(false);
    expect(cachedProjectMember('u1', 'p1', 61_000)).toBe(false);
    rememberProjectMember('u1', 'p1');
    forgetProjectMembership('p1');
    expect(cachedProjectMember('u1', 'p1')).toBe(false);
  });

  it('asks Supabase once for repeated requests with the same token, and again after a failure', async () => {
    const access = token(Math.floor(Date.now() / 1000) + 3600);
    const getUser = vi.fn().mockResolvedValueOnce({ data: { user: null }, error: { message: 'invalid', status: 401 } })
      .mockResolvedValue({ data: { user }, error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: 'p1' }, error: null });
    const client = { auth: { getUser }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) };
    const gateway = new AuthGateway({ clientFactory: () => client as never });
    const headers = { authorization: `Bearer ${access}` };
    await expect(gateway.authenticate(headers)).rejects.toMatchObject({ statusCode: 401 });
    const first = await gateway.authenticate(headers);
    await gateway.authenticate(headers);
    expect(getUser).toHaveBeenCalledTimes(2);
    await gateway.requireProjectMember(first, 'p1');
    await gateway.requireProjectMember(first, 'p1');
    expect(maybeSingle).toHaveBeenCalledTimes(1);
  });
});
