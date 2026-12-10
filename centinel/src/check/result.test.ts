import { describe, expect, it } from 'vitest';
import type { AutoTestEntry, AutoTestSession } from '../autotest/types';
import type { Finding, Requirement, StaticSession } from '../types';
import { browserProblem, buildCheckResult, checkProblemSummary, codeProblem, hasCoverageGaps, displayTitle, tallyRequirements } from './result';
import { problemCountTone } from '../components/ProblemCountIcon';
import type { CheckRecord } from './types';

const check = (patch: Partial<CheckRecord> = {}): CheckRecord => ({
  id: 'c1', createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', projectId: 'p1', projectName: 'sample-shop',
  documents: [], focus: '', mode: 'both', phase: 'running', reviewId: 'r1', autoTestId: 'a1', notes: [], ...patch,
});

const review = (patch: Partial<StaticSession> = {}): StaticSession => ({
  id: 'r1', projectId: 'p1', name: 'Check', reviewType: 'full' as StaticSession['reviewType'], status: 'completed' as StaticSession['status'], configJson: '{}', progressJson: '{}',
  remarks: '', finalSummary: '', failureReason: '', createdAt: '', updatedAt: '', baseRef: '', headRef: '', changedFilesJson: '[]', parentSessionId: '', reviewDiffJson: '', ...patch,
});

const finding = (patch: Partial<Finding> = {}): Finding => ({
  id: 'f1', projectId: 'p1', sessionId: 'r1', source: 'static', severity: 'high', priority: 'high', riskLevel: 'critical', title: 'Orders open without sign-in',
  description: 'The route never checks the user.', status: 'new', createdAt: '', artifactId: null, category: 'security', evidenceText: 'return orders', recommendation: 'Check the user.',
  confidence: 'high', fromRemarks: false, filePath: 'server.js', lineNumber: 76, ...patch,
});

const test = (patch: Partial<AutoTestEntry> = {}): AutoTestEntry => ({
  id: 't1', name: 'Unknown email uses the generic error', goal: 'Generic error', rationale: '', requirementRef: 'REQ-1', sourceRefs: [{ path: 'server.js', line: 43 }],
  checks: [{ id: 'k1', criterionId: 'REQ-1', description: 'The generic message is shown.', required: true, kind: 'visible_text' }], startPath: '/', state: 'failed',
  checkResults: [{ checkId: 'k1', criterionId: 'REQ-1', verdict: 'failed', observed: 'Expected visible text absent.', reason: 'missing', evidenceIds: [] }],
  explanation: 'The handler returns a specific message.', runId: 'run-1', ...patch,
});

const session = (tests: AutoTestEntry[], patch: Partial<AutoTestSession> = {}): AutoTestSession => ({
  schemaVersion: 1, id: 'a1', projectId: 'p1', ownerId: 'o', folder: '/x', createdAt: '', updatedAt: '', stage: 'completed', error: null, repository: null, launch: null,
  exploration: null, lanes: [], laneLimit: 3, laneNote: null, tests, dropped: [], summary: { passed: 0, failed: 0, uncertain: 0, blocked: 0, notTested: 0, limitations: ['Only the journeys listed were tested.'] }, ...patch,
});

describe('check result', () => {
  it.each([
    { categories: [] },
    { categories: ['requirements', 'design', 'standards'] },
  ] satisfies Array<{ categories: Array<'requirements' | 'design' | 'standards'> }>)('adds only the confirmed project gaps to the result ($categories)', ({ categories }) => {
    const result = buildCheckResult({
      check: check({ mode: 'code', autoTestId: undefined, readiness: { state: 'completed', missing: categories } }),
      review: review(), findings: [], autoTest: null, requirements: [],
    });
    expect(result.codeGaps).toHaveLength(categories.length);
    expect(result.foundInCode).toHaveLength(0);
    expect(result.verdict).toBe(categories.length ? 'The check finished with gaps.' : 'No problems found.');
  });

  it.each([['missing', 0, true], ['missing', 1, false], ['unknown', 0, false], ['provided', 0, false]] as const)(
    'shows the standards gap for saved presence %s and %s enabled rules only when applicable', (presence, enabledStandardRuleCount, shown) => {
      const result = buildCheckResult({
        check: check({ mode: 'code', autoTestId: undefined }), review: review(), findings: [], autoTest: null, requirements: [],
        evidenceAssessment: { id: 'assessment', projectId: 'p1', reviewId: 'r1', reviewType: 'code_review', readiness: 'ready',
          assessedAt: '', artifactCount: 3, availableArtifactCount: 3, staleArtifactCount: 0, confirmedRequirementCount: 0,
          enabledStandardRuleCount, gaps: [], contradictions: [], governance: { scopeComplete: false,
            categories: [{ kind: 'standards', presence, quality: 'unchecked', items: [] }] } },
      });
      expect(result.codeGaps.some(gap => gap.startsWith('Coding standards are missing'))).toBe(shown);
      expect(result.verdict).toBe(shown ? 'The check finished with gaps.' : 'No problems found.');
    },
  );

  it('groups browser-proven and code problems, counts only open findings, and writes the verdict', () => {
    const result = buildCheckResult({
      check: check(),
      review: review(),
      findings: [finding(), finding({ id: 'f2', status: 'dismissed', title: 'Dismissed' }), finding({ id: 'f3', riskLevel: 'low', title: 'Debug output' })],
      autoTest: session([test(), test({ id: 't2', name: 'Checkout passes', state: 'passed', checkResults: [] })]),
      requirements: [],
    });
    expect(result.finished).toBe(true);
    expect(result.proven.map(problem => problem.title)).toEqual(['Unknown email uses the generic error']);
    expect(result.foundInCode.map(problem => problem.title)).toEqual(['Orders open without sign-in', 'Debug output']);
    expect(result.verdict).toBe('3 problems found. 1 proven in the browser.');
    expect(result.passedBrowserTests).toBe(1);
    expect(result.notes).toEqual(['Only the journeys listed were tested.']);
    expect(result.notChecked).toEqual([]);
  });

  it('lists a member page that showed a form to a signed-out visitor as a browser problem', () => {
    const access = test({ id: 'acc', kind: 'access', name: 'Signed-out visitors cannot open member pages', state: 'failed', runId: undefined, checks: [], checkResults: [], sourceRefs: [], requirementRef: null, explanation: null,
      access: { pages: [
        { path: '/tournaments/create', ok: false, basis: 'the address contains “create”', fields: 3, fieldNames: ['Name', 'Venue', 'Fee'], outcome: 'form_shown' },
        { path: '/notifications', ok: true, basis: 'the address contains “notifications”', fields: 0, fieldNames: [], outcome: 'sign_in_prompt' },
      ] } });
    const problem = browserProblem(access);
    expect(problem.browserChecks).toEqual([{
      expected: '/tournaments/create sends a signed-out visitor to sign in, or says sign-in is needed (the address contains “create”, so it looks like a page for signed-in users).',
      observed: 'A signed-out visitor saw a form with 3 fields (Name, Venue, Fee) and no sign-in message.',
    }]);
    expect(buildCheckResult({ check: check({ mode: 'browser', reviewId: undefined }), review: null, findings: [], autoTest: session([access]), requirements: [] }).proven.map(item => item.title))
      .toEqual(['Signed-out visitors cannot open member pages']);
  });

  it('never gives a code problem the Browser mark, because the link is not built', () => {
    expect(codeProblem(finding()).marks).toEqual(['code']);
    expect(browserProblem(test()).marks).toEqual(['browser']);
  });

  it('allows saved assertion-only tests to replay but keeps fixed suite tests out of replay', () => {
    const assertionOnly = test({ id: 'assertion-only', controls: [] });
    const fixed = test({ id: 'fixed', kind: 'smoke', controls: [], smoke: { pages: [{ path: '/', status: 500, ok: false, problem: 'The page answered with HTTP 500.' }] } });
    const result = buildCheckResult({ check: check(), review: review(), findings: [], autoTest: session([assertionOnly, fixed]), requirements: [] });
    expect(result.proven.map(problem => problem.testRef?.reusable)).toEqual([true, false]);
  });

  it('keeps an earlier browser startup failure visible after falling back to Code', () => {
    const result = buildCheckResult({
      check: check({ mode: 'code', autoTestId: undefined, notes: ['Browser tests did not start: the browser test service was not available.'] }),
      review: review(), findings: [], autoTest: null, requirements: [],
    });
    expect(result.codeState).toBe('done');
    expect(result.browserState).toBe('not_requested');
    expect(result.browserGaps).toEqual(['Browser tests did not start: the browser test service was not available.']);
    expect(result.verdict).toBe('The check finished with gaps.');
  });

  it('never shows the internal pre-check term when the assessment is not loaded (alpha A-3)', () => {
    const result = buildCheckResult({ check: check({ mode: 'code' }), review: review({ status: 'blocked', failureReason: 'Evidence sufficiency assessment blocked this Review.' }), findings: [], requirements: [], autoTest: null });
    expect(result.codeGaps.join(' ')).not.toMatch(/Evidence sufficiency/);
    expect(result.codeGaps).toContain('The code review stopped before it finished: Centinel could not prepare enough of the selected code to review it, so no AI review ran. Try a smaller folder or fewer files.');
  });

  it('reports the Code blocker separately after an unsupported Browser startup', () => {
    const result = buildCheckResult({
      check: check({ mode: 'code', requestedMode: 'both' }),
      review: review({ status: 'blocked', failureReason: 'Evidence sufficiency assessment blocked this Review.' }),
      findings: [], requirements: [],
      autoTest: session([], { stage: 'failed', error: { reason: 'unsupported', message: 'This app starts with Docker.' } }),
      evidenceAssessment: {
        id: 'assessment', reviewId: 'r1', projectId: 'p1', reviewType: 'code_review', readiness: 'blocked',
        assessedAt: '', artifactCount: 134, availableArtifactCount: 134, staleArtifactCount: 0,
        confirmedRequirementCount: 0, enabledStandardRuleCount: 0, contradictions: [],
        gaps: [{ id: 'limit', code: 'source_analysis_context_limit', severity: 'blocking',
          title: 'Assessment limit', detail: 'Scope exceeded the limit.', remediation: 'Reduce scope.', affectedStages: ['model_analysis'] }],
      },
    });
    expect(result.browserState).toBe('paused');
    expect(result.proven).toHaveLength(0);
    expect(result.codeState).toBe('failed');
    expect(result.codeGaps).toEqual(['The selected files exceed the Code Review assessment limit. Review a smaller folder or file and try again.']);
    expect(result.browserGaps).toEqual(['Switched to Code because Browser could not start. This app starts with Docker.']);
  });

  it('replaces the runner note with plain words and keeps real page text', () => {
    expect(browserProblem(test()).browserChecks).toEqual([{ expected: 'The generic message is shown.', observed: 'This was not shown on the page.' }]);
    const shown = browserProblem(test({ checkResults: [{ checkId: 'k1', criterionId: 'REQ-1', verdict: 'failed', observed: 'No account uses this email.', reason: '', evidenceIds: [] }] }));
    expect(shown.browserChecks?.[0].observed).toBe('No account uses this email.');
  });

  it('shows the first sentence of a rule finding title without its rule id', () => {
    expect(displayTitle('[secrets-api-key] Possible hardcoded credential in "password". Verify whether it is sensitive.')).toBe('Possible hardcoded credential in "password"');
    expect(displayTitle('Order Ownership Bypass')).toBe('Order Ownership Bypass');
  });

  it('says no problems only after both parts finished, and names what was checked', () => {
    const result = buildCheckResult({ check: check(), review: review(), findings: [], autoTest: session([test({ state: 'passed', checkResults: [] })]), requirements: [] });
    expect(result.verdict).toBe('No problems found.');
    expect(result.verdictDetail).toBe('Centinel checked the code and 1 browser test.');
  });

  it('does not call a check clean when a browser test could not finish (alpha, 6 Dec 2026)', () => {
    const result = buildCheckResult({ check: check(), review: review(), findings: [], autoTest: session([test({ state: 'passed', checkResults: [] }), test({ id: 't2', name: 'Reach registration', state: 'blocked', reason: 'no control' })]), requirements: [] });
    expect(result.verdict).toBe('The check finished with gaps.');
    expect(result.verdictDetail).toBe('Some parts were not checked. They are listed below.');
    expect(hasCoverageGaps(result)).toBe(true);
  });

  it('is not finished while a part is running', () => {
    const result = buildCheckResult({ check: check(), review: review({ status: 'running' as StaticSession['status'] }), findings: [], autoTest: session([]), requirements: [] });
    expect(result.finished).toBe(false);
    expect(result.verdict).toBe('Checking…');
  });

  it('lists what was not checked: stopped parts, unclear tests and review gaps', () => {
    const progressJson = JSON.stringify({ coverage: 'partial', unverifiedParts: [{ reason: 'model_timeout', files: ['src/big.js'], features: [] }] });
    const result = buildCheckResult({
      check: check({ notes: ['3 files in the folder were skipped (unsupported type or too large).'] }),
      review: review({ progressJson }),
      findings: [finding()],
      autoTest: session([test({ id: 't3', name: 'Login', state: 'blocked', reason: 'no sign-in form' })]),
      requirements: [],
    });
    expect(result.notChecked).toEqual([
      '3 files in the folder were skipped (unsupported type or too large).',
      'src/big.js: The AI did not answer within the time limit.',
    ]);
    // A stuck test with a saved run is kept with that run, so its steps can be opened.
    expect(result.stuckTests).toEqual([{ key: 'test:t3', text: 'Browser test “Login”: it could not run (no sign-in form).', runId: 'run-1', name: 'Login', why: 'It could not run', reason: 'no sign-in form' }]);
    // Skipped files stay with the code; parts the review could not confirm are explained under How this was tested.
    expect(result.codeGaps).toEqual(['3 files in the folder were skipped (unsupported type or too large).']);
    expect(result.notes).toContain('src/big.js: The AI did not answer within the time limit.');
    expect(result.browserGaps).toEqual([]);
    expect(result.verdictDetail).toBe('Some parts could not be checked. Each is shown with its part below.');
  });

  it('reports a check that could not start', () => {
    const result = buildCheckResult({ check: check({ phase: 'failed', reviewId: undefined, autoTestId: undefined, error: 'No readable files were found.' }), review: null, findings: [], autoTest: null, requirements: [] });
    expect(result.verdict).toBe('The check could not start.');
    expect(result.verdictDetail).toBe('No readable files were found.');
  });

  it.each([false, true])('keeps verification gaps out of the result when findings are present: %s', withFinding => {
    const progressJson = JSON.stringify({ coverage: 'partial', unverifiedParts: [
      { reason: 'semantic_support', files: ['orders.js'], features: [] },
      { reason: 'uncertain_citation', files: ['index.js'], features: [] },
    ] });
    const result = buildCheckResult({ check: check({ mode: 'code', autoTestId: undefined }),
      review: review({ progressJson }), findings: withFinding ? [finding()] : [], autoTest: null, requirements: [] });
    expect(result).toMatchObject({ codeState: 'done', finished: true, notChecked: [], notes: [], verdictDetail: null });
    expect(result.verdict).toBe(withFinding ? '1 problem found in the code.' : 'The check is complete.');
  });

  it('marks parts that were not requested', () => {
    const result = buildCheckResult({ check: check({ mode: 'code', autoTestId: undefined }), review: review(), findings: [], autoTest: null, requirements: [] });
    expect(result.browserState).toBe('not_requested');
    expect(result.verdictDetail).toBe('Centinel checked the code.');
  });
});

describe('requirement tally', () => {
  const requirement = (id: string, title: string): Requirement => ({ id, projectId: 'p1', title, description: '', category: '', priority: '', createdAt: '' });

  it('counts not met from failed tests and linked findings, met from passing tests, and the rest as not checked', () => {
    const tally = tallyRequirements(
      [requirement('u1', 'REQ-1: Generic sign-in error'), requirement('u2', 'REQ-2: Totals'), requirement('u3', 'REQ-3: Orders are private')],
      [test(), test({ id: 't2', requirementRef: 'REQ-2', state: 'passed' })],
      [finding({ requirementId: 'u3' })],
    );
    expect(tally).toEqual({ total: 3, notMet: 2, met: 1, notChecked: 0, notMetNames: ['REQ-1: Generic sign-in error', 'REQ-3: Orders are private'], metNames: ['REQ-2: Totals'] });
  });

  it('falls back to the requirement IDs the tests named, and returns null with none', () => {
    expect(tallyRequirements([], [test()], [])).toEqual({ total: 1, notMet: 1, met: 0, notChecked: 0, notMetNames: ['REQ-1'], metNames: [] });
    expect(tallyRequirements([], [test({ requirementRef: null })], [])).toBeNull();
  });
});

describe('fixed full-check tests', () => {
  it('turns failing smoke pages and usability rules into browser problems', () => {
    const smoke = test({ id: 's', kind: 'smoke', name: 'Pages open without errors', state: 'failed', checks: [], checkResults: undefined,
      smoke: { pages: [{ path: '/', status: 200, ok: true, problem: null }, { path: '/orders', status: 500, ok: false, problem: 'The page answered with HTTP 500.' }] } });
    const usability = test({ id: 'u', kind: 'usability', name: 'Usability of the first page', state: 'failed', checks: [], checkResults: undefined,
      usability: { sampled: 8, uncertain: 1, limitations: [], failures: [{ rule: 'labels', expected: 'Every control has a name.', observed: '2 controls have no label or name.', count: 2 }] } });
    expect(browserProblem(smoke).browserChecks).toEqual([{ expected: '/orders opens without errors.', observed: 'The page answered with HTTP 500.' }]);
    expect(browserProblem(usability).browserChecks).toEqual([{ expected: 'Every control has a name.', observed: '2 controls have no label or name.' }]);
    const result = buildCheckResult({ check: check({ autoTestId: 'a', mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([smoke, usability]) });
    expect(result.proven.map(problem => problem.title)).toEqual(['Pages open without errors', 'Usability of the first page']);
    expect(result.proven.every(problem => problem.testRef?.reusable === false)).toBe(true);
  });

  it('says how far the exploration got and what it did not try', () => {
    const explore = test({ id: 'e', kind: 'exploratory', name: 'Explore the app', state: 'passed', exploration: { screens: 4, actions: 6, untried: 9, truncated: false } });
    const result = buildCheckResult({ check: check({ autoTestId: 'a', mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([explore]) });
    // An older record counts controls again on each screen, so its count is a note, not a gap.
    expect(result.notChecked).toEqual([]);
    expect(result.notes).toContain('The exploratory test reached 4 screens and pressed 6 controls. This check was saved before Centinel counted each control once, so it cannot say whether any control was left unpressed.');
    const current = test({ id: 'e3', kind: 'exploratory', name: 'Explore the app', state: 'passed', exploration: { screens: 4, actions: 6, untried: 2, seen: 8, truncated: false } });
    expect(buildCheckResult({ check: check({ autoTestId: 'a', mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([current]) }).browserGaps)
      .toEqual(['The exploratory test reached 4 screens and pressed 6 controls. 2 controls it was allowed to press were not tried.']);
    const complete = test({ id: 'e2', kind: 'exploratory', name: 'Explore the app', state: 'passed', exploration: { screens: 5, actions: 5, untried: 0, outOfScope: 4, truncated: false } });
    const done = buildCheckResult({ check: check({ autoTestId: 'a', mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([complete]) });
    expect(done.notChecked).toEqual([]);
    expect(done.notes).toContain('The exploratory test reached 5 screens and pressed 5 controls. It tried every control it was allowed to press. 4 other controls were not pressed: exploration never types, orders, pays, deletes or sends, and it skips controls it cannot tell apart from others with the same name.');
  });
});

describe('project unit tests in a check', () => {
  const unit = (patch: Partial<AutoTestEntry>) => test({ id: 'unit', kind: 'unit', name: 'Project unit tests', checks: [], checkResults: undefined, sourceRefs: [], requirementRef: null, ...patch });
  it('keeps unit results apart from browser problems and counts', () => {
    const failed = unit({ state: 'failed', unit: { outcome: 'failed', script: 'test:unit', framework: 'Vitest 3.2.4', reason: '', counts: { total: 54, passed: 43, failed: 1, skipped: 10 }, failures: [{ file: 'src/a.test.ts', name: 'adds', message: 'expected 2 to be 3' }] } });
    const browser = test({ state: 'passed' });
    const result = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([browser, failed]) });
    expect(result.proven).toEqual([]);
    expect(result.browserTestCount).toBe(1);
    expect(result.unitTests).toEqual({ state: 'failed', line: '43 of 54 unit tests passed, 10 skipped, 1 failed.', failures: [{ file: 'src/a.test.ts', name: 'adds', message: 'expected 2 to be 3' }], failureTotal: 1 });
  });

  it('says why unit tests did not run', () => {
    const skipped = unit({ state: 'not_tested', unit: { outcome: 'unsupported', script: null, framework: null, counts: null, failures: [], reason: "The project's tests use Jest. Centinel can only run a plain Vitest script for now." } });
    const result = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([skipped]) });
    expect(result.unitTests?.line).toBe("The unit tests did not run: The project's tests use Jest. Centinel can only run a plain Vitest script for now.");
    expect(result.notChecked).toContain("Unit tests did not run: The project's tests use Jest. Centinel can only run a plain Vitest script for now.");
  });
});

describe('what counts as not checked', () => {
  it('never calls a finished check with no browser test clean, and shows why none ran (alpha A-6)', () => {
    const reply = 'No tests can be written: the scanned pages expose zero interactive controls.';
    const empty = session([], { reply, exploration: { pages: [{ path: '/', controls: 0 }, { path: '/register', controls: 0 }], controls: 0 }, summary: { passed: 0, failed: 0, uncertain: 0, blocked: 0, notTested: 0, limitations: [] } });
    const browserOnly = buildCheckResult({ check: check({ mode: 'browser', reviewId: undefined }), review: null, findings: [], requirements: [], autoTest: empty });
    expect(browserOnly.verdict).toBe('Nothing was tested in the browser.');
    expect(browserOnly.verdictDetail).toBe('No browser test ran. The reason is shown below.');
    expect(browserOnly.browserGaps).toEqual([`Browser tests did not run: no test was written. The app started, but Centinel found no links, buttons or fields on the pages it opened (/, /register). The app may not have loaded, for example because settings it needs are missing. The AI said: “${reply}”`]);
    expect(browserOnly.notChecked).toHaveLength(1);
    // The sidebar, header and project panel show a warning, not a clean tick.
    expect(checkProblemSummary(browserOnly)).toMatchObject({ problemCount: 0, coverageIncomplete: true });
    expect(problemCountTone(checkProblemSummary(browserOnly))).toBe('incomplete');
    expect(problemCountTone({ problemCount: 0 })).toBe('none');
    // With a finished code review the check finished with gaps instead.
    const both = buildCheckResult({ check: check(), review: review(), findings: [], requirements: [], autoTest: session([], { exploration: { pages: [{ path: '/', controls: 4 }], controls: 4 } }) });
    expect(both.verdict).toBe('The check finished with gaps.');
    expect(both.browserGaps).toEqual(['Browser tests did not run: no test was written.']);
  });

  it('does not list a project without unit tests as a gap, but does list tests Centinel cannot run', () => {
    const unit = (present: boolean, reason: string) => test({ id: 'u', kind: 'unit', name: 'Project unit tests', state: 'not_tested', checks: [], checkResults: undefined, sourceRefs: [],
      unit: { outcome: 'unsupported', script: null, framework: null, counts: null, failures: [], reason, present } });
    const none = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([unit(false, 'The project has no unit tests.'), test({ id: 'b', state: 'passed', checkResults: [] })]) });
    expect(none.notChecked).toEqual([]);
    expect(none.unitTests?.line).toBe('This project has no unit tests.');
    const jest = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([unit(true, "The project's tests use Jest. Centinel can only run a plain Vitest script for now."), test({ id: 'b', state: 'passed', checkResults: [] })]) });
    expect(jest.notChecked).toEqual(["Unit tests did not run: The project's tests use Jest. Centinel can only run a plain Vitest script for now."]);
  });
});

describe('reruns and several explorations', () => {
  it('says when a test was run a second time and adds up the explorations', () => {
    const rerun = test({ id: 'r1', name: 'Discount', state: 'passed', firstAttempt: { runId: 'run-0', reason: 'control already activated' } });
    const stuck = test({ id: 'r2', name: 'Totals', state: 'blocked', reason: 'target must be unique', firstAttempt: { runId: 'run-9', reason: 'x' } });
    const explore = (id: string, screens: number, actions: number, untried: number) => test({ id, kind: 'exploratory', name: `Explore ${id}`, state: 'passed', exploration: { screens, actions, untried, truncated: false, seen: 10, outOfScope: 0 } });
    const result = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([rerun, stuck, explore('a', 3, 5, 4), explore('b', 2, 6, 0)]) });
    expect(result.notes).toContain('1 browser test could not run the first time and was run again on a fresh copy of the app; its result comes from the second run.');
    expect(result.stuckTests[0].text).toBe('Browser test “Totals”: it could not run, also when run a second time (Centinel could not tell which control the AI meant, so it did not press it).');
    expect(result.notChecked).toContain('2 exploratory runs reached 5 screens and pressed 11 controls in total. 4 controls it was allowed to press were not tried.');
  });
});

describe('confirmed browser problems', () => {
  it('lists a failure only once a second run confirmed it, and a one-off failure as unclear', () => {
    const confirmed = test({ id: 'c1', name: 'Wrong email', state: 'failed', firstAttempt: { runId: 'run-0', reason: null, state: 'failed' } });
    const flaky = test({ id: 'c2', name: 'Totals', state: 'uncertain', reason: 'It failed once and passed once on fresh copies of the app, so it is not counted as a problem.', firstAttempt: { runId: 'run-8', reason: null, state: 'failed' } });
    const result = buildCheckResult({ check: check({ mode: 'browser' }), review: null, findings: [], requirements: [], autoTest: session([confirmed, flaky]) });
    expect(result.proven.map(problem => problem.title)).toEqual(['Wrong email']);
    expect(result.notes).toContain('Every browser problem is run a second time on a fresh copy of the app before it is listed; 1 problem failed both times.');
    expect(result.stuckTests[0].text).toContain('the result was unclear, also when run a second time (It failed once and passed once');
  });
});
