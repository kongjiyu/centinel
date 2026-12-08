import { describe, expect, it } from 'vitest';
import { hashToScreen, resolveAppRoute, screenToHash } from './screenHash';

describe('screen hash routing', () => {
  it('round-trips pages with identifiers and drafts', () => {
    const check = { name: 'check' as const, checkId: 'c-1' };
    expect(hashToScreen(screenToHash(check))).toEqual(check);
    const draft = { name: 'new-check' as const, draft: { projectId: 'p-1', focus: 'Check & confirm', mode: 'browser' as const, documents: [] } };
    expect(hashToScreen(screenToHash(draft))).toEqual(draft);
  });
  it('drops one-shot entry actions and ignores non-route hashes', () => {
    expect(screenToHash({ name: 'projects', initialCreate: true })).toBe('#/projects');
    expect(hashToScreen('#access_token=abc&type=recovery')).toBeNull();
    expect(hashToScreen('#review')).toBeNull();
    expect(hashToScreen('#/unknown')).toBeNull();
    expect(hashToScreen('#/%XY')).toBeNull();
    expect(hashToScreen('#/check?checkId=c-1&name=review-activity')).toEqual({ name: 'check', checkId: 'c-1' });
  });
  it.each(['project-detail', 'review-entry', 'review-activity', 'review-finding', 'review-playground', 'review-directory',
    'reviews', 'dynamic-testing', 'dynamic-session', 'dynamic-directory', 'evidence-browser'])('routes retired %s links to current screens', route => {
    expect(hashToScreen(`#/${route}?projectId=p-1&sessionId=old&runId=old&initialAction=dynamic`)).toEqual({ name: 'project', projectId: 'p-1' });
    expect(hashToScreen(`#/${route}`)).toEqual({ name: 'new-check' });
  });
  it('blocks legacy in-app navigation including one-shot actions', () => {
    expect(resolveAppRoute({ name: 'project-detail', projectId: 'p-1', initialAction: 'dynamic' })).toEqual({ name: 'project', projectId: 'p-1' });
    expect(resolveAppRoute({ name: 'review-activity', projectId: 'p-1', sessionId: 'r-1' })).toEqual({ name: 'project', projectId: 'p-1' });
  });
});
