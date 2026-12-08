import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoTestEntry, AutoTestSession, RunTimeline } from '../autotest/types';
import type { Finding } from '../types';
import { checkSummaryMarkdown, exportCheckSummary } from './exportCheckSummary';
import { buildCheckResult } from './result';
import type { CheckRecord } from './types';
import type { CheckData } from './useCheckData';

const mocks = vi.hoisted(() => ({ save: vi.fn(), writeTextFile: vi.fn() }));
vi.mock('@tauri-apps/api/dialog', () => ({ save: mocks.save }));
vi.mock('@tauri-apps/api/fs', () => ({ writeTextFile: mocks.writeTextFile }));

const check: CheckRecord = {
  id: 'c1', createdAt: '2026-12-06T01:52:02.000Z', updatedAt: '2026-12-06T01:58:22.000Z', finishedAt: '2026-12-06T01:58:22.000Z',
  projectId: 'p1', projectName: 'Sport-Stacking-Website', title: 'Browse checks', documents: [], focus: 'Check browsing.',
  mode: 'both', phase: 'done', reviewId: 'r1', autoTestId: 'a1', notes: [],
};

const entry = (patch: Partial<AutoTestEntry>): AutoTestEntry => ({
  id: 't', name: 'Test', goal: 'Open the records page', rationale: '', requirementRef: null, sourceRefs: [], startPath: '/',
  checks: [{ id: 'k1', criterionId: 'c', description: 'The page shows “Records”.', required: true, kind: 'visible_text' }],
  state: 'passed', runId: undefined, ...patch,
});

const session = (tests: AutoTestEntry[]): AutoTestSession => ({
  schemaVersion: 1, id: 'a1', projectId: 'p1', ownerId: 'o', folder: '/private/home/folder', createdAt: '', updatedAt: '', stage: 'completed',
  error: null, repository: null, launch: null, exploration: null, lanes: [], laneLimit: 3, laneNote: null, tests, dropped: [],
  summary: { passed: 0, failed: 0, uncertain: 0, blocked: 0, notTested: 0, limitations: ['Only the journeys listed were tested.'] },
});

const finding: Finding = {
  id: 'f1', projectId: 'p1', sessionId: 'r1', source: 'static', severity: 'high', priority: 'high', riskLevel: 'high',
  title: 'Create page has no sign-in guard', description: 'The route renders for signed-out visitors.', status: 'new', createdAt: '',
  artifactId: null, category: 'security', evidenceText: '{ path: "/tournaments/create" }', recommendation: 'Guard the route.',
  confidence: 'high', fromRemarks: false, filePath: 'src/config/routes.tsx', lineNumber: 40,
};

function data(tests: AutoTestEntry[], findings: Finding[] = []): CheckData {
  const autoTest = session(tests);
  const review = { id: 'r1', status: 'completed' } as CheckData['review'];
  return {
    review, findings, trace: null, autoTest, requirements: [], live: {} as CheckData['live'], loadError: null,
    result: buildCheckResult({ check, review, findings, autoTest, requirements: [] }),
  };
}

describe('exported check report', () => {
  it('lists each problem with where, expected and observed, saved steps and the fix', () => {
    const failed = entry({
      id: 't1', name: 'Records link opens records', state: 'failed', runId: 'run-1', startPath: '/athletes',
      sourceRefs: [{ path: 'src/App.tsx', line: 12 }], firstAttempt: { runId: 'run-0', reason: null, state: 'failed' },
      checkResults: [{ checkId: 'k1', criterionId: 'c', verdict: 'failed', observed: 'The page shows “Not found”.', reason: '', evidenceIds: [] }],
      explanation: 'The link points to /record.',
    });
    const timeline: RunTimeline = { runId: 'run-1', state: 'completed', verdict: 'failed', reason: null, truncated: false, steps: [
      { step: 1, action: 'click', target: '“Records” link', page: '/athletes', result: 'success', error: null, typedLength: null, screenshot: false },
      { step: 2, action: 'type', target: 'search field', page: '/records', result: 'success', error: null, typedLength: 4, screenshot: false },
    ] };
    const report = checkSummaryMarkdown(check, data([failed, entry({ id: 't2', name: 'Home opens' })], [finding]), new Map([['run-1', timeline]]));

    expect(report).toContain('# Test report: Sport-Stacking-Website');
    expect(report).toContain('- **Problems:** 2 (1 proven in the browser, 1 found in code)');
    expect(report).toContain('### 1. Records link opens records');
    expect(report).toContain('- **Where:** page `/athletes`, code `src/App.tsx:12`');
    expect(report).toContain('- **Confirmed:** it failed on two separate fresh copies of the app.');
    expect(report).toContain('| The page shows “Records”. | The page shows “Not found”. |');
    expect(report).toContain('1. Opened `/athletes`\n2. Clicked “Records” link on `/athletes`\n3. Typed 4 characters into search field on `/records`');
    expect(report).toContain('**AI explanation** (written by AI, may be wrong): The link points to /record.');
    expect(report).toContain('### 2. Create page has no sign-in guard');
    expect(report).toContain('- **Risk:** High');
    expect(report).toContain('- **Where:** `src/config/routes.tsx:40`');
    expect(report).toContain('**Suggested fix:** Guard the route.');
    expect(report).toContain('{ path: "/tournaments/create" }');
    expect(report).toContain('| Home opens | Passed | from `/`: The page shows “Records”. |');
    // Plain prose is not littered with backslashes, and the local folder never appears.
    expect(report).not.toContain('Sport\\-Stacking');
    expect(report).not.toContain('/private/home/folder');
  });

  it('says when nothing was confirmed and lists unclear tests under Needs a look', () => {
    const unclear = entry({ id: 't3', name: 'Athletes to tournaments', state: 'uncertain', runId: 'run-3', reason: 'Failed once and passed once.', firstAttempt: { runId: 'run-2', reason: null, state: 'failed' } });
    const report = checkSummaryMarkdown(check, data([unclear, entry({ id: 't4', name: 'Home opens' })]));

    expect(report).toContain('No confirmed problem. Parts of the app were not checked or gave no clear result; they are listed below.');
    expect(report).toContain('## Needs a look');
    expect(report).toContain('### Athletes to tournaments');
    expect(report).toContain('- **Why:** Failed once and passed once.');
    expect(report).toContain('**How to reproduce:** open `/` and open the records page');
    expect(report).toContain('| Athletes to tournaments | Unclear |');
    expect(report).not.toContain('How to let more of the app be tested');
  });

  it('lists local set-up suggestions with the fix and what it would allow', () => {
    const value = data([entry({ id: 't5', name: 'Home opens' })]);
    value.autoTest!.repository = { fingerprint: 'f', files: 1, routes: 1, forms: 0, requirements: false, truncated: false, persistence: [],
      setup: { envExample: false, envNames: ['VITE_FIREBASE_API_KEY'], hostedServices: ['Firebase'], seededAccounts: 0, demoAccountsDocumented: false } };
    const report = checkSummaryMarkdown(check, value);
    expect(report).toContain('## How to let more of the app be tested');
    expect(report).toContain('1. The app uses Firebase.');
    expect(report).toContain('   - **Fix:** Let the app use the Firebase Local Emulator Suite');
    expect(report).toContain('   - **So that:** sign-in, lists and saving can be tested on a local copy without a real Firebase project.');
    expect(report).toContain('2. The code reads a setting (`VITE_FIREBASE_API_KEY`)');
  });
});

describe('check report export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.save.mockResolvedValue('C:/tmp/check-report.md');
    mocks.writeTextFile.mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_IPC__', vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it('uses the Centinel name in the saved report filename', async () => {
    const savedCheck = { ...check, id: 'check-123' };

    await expect(exportCheckSummary(savedCheck, data([]))).resolves.toBe(true);

    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'centinel-check-check-123.md' }));
    expect(mocks.writeTextFile).toHaveBeenCalledOnce();
  });
});
