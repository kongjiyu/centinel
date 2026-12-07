import { createHash } from 'node:crypto';
import type { User } from '@supabase/supabase-js';

/**
 * Supabase egress (7 December 2026): an idle project page sent about 1,000 requests a minute to Supabase, mostly
 * `auth/v1/user` (one per sidecar request) and `projects?id=` membership lookups (one per project-scoped call).
 * The hosted organization exceeded its egress and log quotas. These caches remember only successful answers for a
 * short time; failures are never cached, and every data query still runs under the caller's own RLS bearer.
 */
const TTL_MS = 60_000;
const MAX_ENTRIES = 512;

type Entry<T> = { value: T; until: number };

function bounded<T>(map: Map<string, Entry<T>>, key: string, entry: Entry<T>) {
  map.delete(key);
  map.set(key, entry);
  while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
}

function fresh<T>(map: Map<string, Entry<T>>, key: string, now: number): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.until <= now) { map.delete(key); return undefined; }
  return entry.value;
}

const tokenKey = (accessToken: string) => createHash('sha256').update(accessToken).digest('hex');

function tokenExpiry(accessToken: string): number | null {
  try {
    const claims = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return Number.isSafeInteger(claims.exp) ? claims.exp * 1000 : null;
  } catch { return null; }
}

const verified = new Map<string, Entry<User>>();
const members = new Map<string, Entry<true>>();

/** A user Supabase verified for this exact token within the last minute, never past the token's own expiry. */
export function cachedVerifiedUser(accessToken: string, now = Date.now()): User | undefined {
  return fresh(verified, tokenKey(accessToken), now);
}

export function rememberVerifiedUser(accessToken: string, user: User, now = Date.now()) {
  const expiry = tokenExpiry(accessToken);
  const until = Math.min(now + TTL_MS, expiry ?? now + TTL_MS);
  if (until > now) bounded(verified, tokenKey(accessToken), { value: user, until });
}

/** True when this user's membership of the project was confirmed within the last minute. */
export function cachedProjectMember(userId: string, projectId: string, now = Date.now()): boolean {
  return fresh(members, `${userId}:${projectId}`, now) === true;
}

export function rememberProjectMember(userId: string, projectId: string, now = Date.now()) {
  if (userId && projectId) bounded(members, `${userId}:${projectId}`, { value: true, until: now + TTL_MS });
}

/** Forget remembered membership, for example after a project is deleted or a member removed. */
export function forgetProjectMembership(projectId?: string) {
  if (!projectId) { members.clear(); return; }
  for (const key of [...members.keys()]) if (key.endsWith(`:${projectId}`)) members.delete(key);
}

export function resetVerificationCaches() {
  verified.clear();
  members.clear();
}
