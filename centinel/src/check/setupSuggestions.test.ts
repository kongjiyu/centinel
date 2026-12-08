import { describe, expect, it } from 'vitest';
import type { AutoTestEntry, AutoTestSession, RepoSetup } from '../autotest/types';
import { setupSuggestions } from './setupSuggestions';

const setup = (patch: Partial<RepoSetup> = {}): RepoSetup => ({ envExample: false, envNames: [], hostedServices: [], seededAccounts: 0, demoAccountsDocumented: false, ...patch });
const test = (patch: Partial<AutoTestEntry>): AutoTestEntry => ({ id: 't', name: 'T', goal: '', rationale: '', requirementRef: null, sourceRefs: [], checks: [], startPath: '/', state: 'passed', ...patch });
const session = (repoSetup: RepoSetup | undefined, tests: AutoTestEntry[] = [], patch: Partial<AutoTestSession> = {}): AutoTestSession => ({
  schemaVersion: 1, id: 'a', projectId: 'p', ownerId: 'o', folder: '/f', createdAt: '', updatedAt: '', stage: 'completed', error: null,
  repository: { fingerprint: 'f', files: 1, routes: 1, forms: 0, requirements: false, truncated: false, persistence: [], ...(repoSetup ? { setup: repoSetup } : {}) },
  launch: { recipeId: 'node-script:dev', label: 'node yarn.js run dev --port 64974 --strictPort --host 127.0.0.1', framework: 'vite', url: null, portHonored: true, installing: false, log: '' },
  exploration: null, lanes: [], laneLimit: 1, laneNote: null, tests, dropped: [], summary: null, ...patch,
});
const access = test({ kind: 'access', access: { pages: ['/tournaments/create', '/admins', '/admin/users', '/notifications', '/verify-requests'].map(path => ({ path, ok: true, basis: '', fields: 0, fieldNames: [], outcome: 'no_form' as const })) } });
const noUnit = test({ kind: 'unit', state: 'not_tested', unit: { outcome: 'unsupported', script: null, framework: null, counts: null, failures: [], reason: 'none', present: false } });

describe('local set-up suggestions', () => {
  it('suggests the emulator, an env example, demo accounts and unit tests from saved facts', () => {
    const suggestions = setupSuggestions(session(setup({ hostedServices: ['Firebase'], envNames: ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_PROJECT_ID'] }), [access, noUnit]));
    expect(suggestions.map(item => item.key)).toEqual(['firebase', 'env', 'accounts', 'unit']);
    expect(suggestions[0].fix).toContain('firebase emulators:exec --import=./seed "yarn run dev"');
    expect(suggestions[1].found).toContain('2 settings (`VITE_FIREBASE_API_KEY` and `VITE_FIREBASE_PROJECT_ID`)');
    expect(suggestions[2].found).toContain('5 pages look meant for signed-in users (`/tournaments/create`, `/admins`, `/admin/users` and `/notifications` and others)');
    expect(suggestions[3].fix).toContain('`vitest run`');
    expect(suggestions[0].fix).not.toContain('64974');
    const many = setupSuggestions(session(setup({ envNames: Array.from({ length: 10 }, (_, index) => `VITE_S${index}`) })));
    expect(many[0].found).toContain('10 settings (`VITE_S0`, `VITE_S1`, `VITE_S2`, `VITE_S3`, `VITE_S4`, `VITE_S5`, `VITE_S6`, `VITE_S7` and 2 more)');
  });

  it('suggests nothing without a fact behind it', () => {
    expect(setupSuggestions(null)).toEqual([]);
    expect(setupSuggestions(session(undefined, [access]))).toEqual([]);
    expect(setupSuggestions(session(setup({ envExample: true, envNames: ['API_URL'], seededAccounts: 2 }), [access]))).toEqual([]);
    expect(setupSuggestions(session(setup({ demoAccountsDocumented: true }), [access]))).toEqual([]);
  });

  it('suggests a start script only when no start command was found', () => {
    const failed = session(undefined, [], { stage: 'failed', launch: null, error: { reason: 'unsupported', message: 'No start command found.' } });
    expect(setupSuggestions(failed).map(item => item.key)).toEqual(['start']);
    expect(setupSuggestions(session(setup({ hostedServices: ['Supabase'] })))[0].found).toContain('The app uses Supabase.');
  });
});
