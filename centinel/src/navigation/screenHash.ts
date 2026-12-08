import type { Screen } from '../types';

/**
 * Screen <-> URL hash mapping so Back/Forward, reload and copied links keep the
 * current page. Only hashes starting with "#/" are routes; any other hash (for
 * example an OAuth callback fragment or an in-page anchor) is left untouched.
 */

const SCREEN_NAMES = new Set<Screen['name']>([
  'new-check', 'check', 'project', 'dashboard', 'projects', 'requirements', 'settings', 'help', 'profile',
]);

const RETIRED_SCREEN_NAMES = new Set<Screen['name']>([
  'project-detail', 'review-entry', 'review-activity', 'review-finding', 'review-playground', 'review-directory', 'reviews',
  'dynamic-directory', 'dynamic-testing', 'dynamic-session', 'evidence-browser',
]);

/** One-shot entry actions must not repeat when a page is reloaded or revisited. */
const TRANSIENT_KEYS = new Set(['initialCreate', 'initialAction']);

export function screenToHash(screen: Screen): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(screen)) {
    if (key === 'name' || value === undefined || value === null || TRANSIENT_KEYS.has(key)) continue;
    params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const query = params.toString();
  return `#/${screen.name}${query ? `?${query}` : ''}`;
}

export function isRouteHash(hash: string): boolean {
  return hash.startsWith('#/');
}

export function hashToScreen(hash: string): Screen | null {
  if (!isRouteHash(hash)) return null;
  const [path, query = ''] = hash.slice(2).split('?', 2);
  let name: Screen['name'];
  try { name = decodeURIComponent(path) as Screen['name']; } catch { return null; }
  const params = new URLSearchParams(query);
  if (RETIRED_SCREEN_NAMES.has(name)) return currentDestination(params.get('projectId'));
  if (!SCREEN_NAMES.has(name)) return null;
  if (name === 'projects') return { name: 'new-check' };
  const screen: Record<string, unknown> = { name };
  for (const [key, raw] of params) {
    if (key === 'name' || TRANSIENT_KEYS.has(key)) continue;
    if (raw === 'true' || raw === 'false') screen[key] = raw === 'true';
    else if (raw.startsWith('{')) {
      try { screen[key] = JSON.parse(raw); } catch { return null; }
    } else screen[key] = raw;
  }
  const needsProject = name === 'project' || name === 'requirements';
  if (needsProject && typeof screen.projectId !== 'string') return null;
  if (name === 'project' && 'reviewId' in screen && (typeof screen.reviewId !== 'string' || !screen.reviewId)) return null;
  if (name === 'check' && typeof screen.checkId !== 'string') return null;
  return screen as Screen;
}

function currentDestination(projectId: string | null | undefined): Screen {
  return projectId ? { name: 'project', projectId } : { name: 'new-check' };
}

/** Retired destinations can still appear in bookmarks or older components. */
export function resolveAppRoute(screen: Screen): Screen {
  if (!RETIRED_SCREEN_NAMES.has(screen.name)) return screen;
  return currentDestination('projectId' in screen ? screen.projectId : undefined);
}
