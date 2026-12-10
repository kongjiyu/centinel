import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { resetCheckStore, saveCheck, getCheck } from '../../check/store';
import type { CheckRecord } from '../../check/types';
import { CheckScreen, formatDuration, formatElapsed } from './CheckScreen';

vi.mock('../../api/client', () => ({
  api: {
    getStaticSession: vi.fn(), listStaticFindings: vi.fn(), getReviewHarness: vi.fn(), getReviewEvidenceSufficiency: vi.fn(), autoTest: vi.fn(), listRequirements: vi.fn(),
    cancelStaticSession: vi.fn(), cancelAutoTest: vi.fn(), startAutoTest: vi.fn(), answerAutoTestStartup: vi.fn(), exportProjectReport: vi.fn(),
    dynamicRunSteps: vi.fn(), listArtifacts: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('../../autotest/liveStream', () => ({ openLiveStream: vi.fn() }));

const record = (patch: Partial<CheckRecord> = {}): CheckRecord => ({
  id: 'c1', createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', projectId: 'p1', projectName: 'sample-shop',
  documents: [], focus: '', mode: 'both', phase: 'running', reviewId: 'r1', autoTestId: 'a1', notes: [], ...patch,
});

const reviewSession = (status: string, progress: Record<string, unknown> = {}) => ({ id: 'r1', projectId: 'p1', status, progressJson: JSON.stringify(progress), updatedAt: '2026-11-12T10:05:40.000Z', failureReason: '' });
const failedTest = {
  id: 't1', name: 'Unknown email uses the generic sign-in error', goal: '', rationale: '', requirementRef: 'REQ-1', sourceRefs: [{ path: 'docs/requirements.md', line: 7 }],
  checks: [{ id: 'k1', criterionId: 'REQ-1', description: 'The same generic message is shown.', required: true, kind: 'visible_text' }], startPath: '/', state: 'failed', runId: 'run-1',
  checkResults: [{ checkId: 'k1', criterionId: 'REQ-1', verdict: 'failed', observed: 'Expected visible text absent.', reason: '', evidenceIds: [] }], explanation: 'The `server.js` handler returns a specific message.',
};
const autoSession = (stage: string, tests: unknown[] = [failedTest]) => ({ schemaVersion: 1, id: 'a1', projectId: 'p1', stage, error: null, lanes: [], tests, summary: { passed: 0, failed: 1, uncertain: 0, blocked: 0, notTested: 0, limitations: [] }, launch: null, laneNote: null, updatedAt: '' });
const finding = { id: 'f1', projectId: 'p1', sessionId: 'r1', source: 'static', severity: 'high', priority: 'high', riskLevel: 'critical', title: 'Orders open without sign-in', description: 'The route never checks the user.', status: 'new', createdAt: '', artifactId: null, category: '', evidenceText: '', recommendation: '', confidence: '', fromRemarks: false, filePath: 'server.js', lineNumber: 76 };

describe('Check screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCheckStore();
    vi.mocked(api.listRequirements).mockResolvedValue([]);
    vi.mocked(api.getReviewHarness).mockResolvedValue(null as never);
    vi.mocked(api.getReviewEvidenceSufficiency).mockResolvedValue(null as never);
  });

  it('formats elapsed and finished durations', () => {
    expect(formatElapsed(185_000)).toBe('3:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
    expect(formatDuration(340_000)).toBe('5 min 40 s');
    expect(formatDuration(9_000)).toBe('9 s');
  });

  it('shows Live while a part runs, with validated titles appearing in the code findings section', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running', { stage: 'model_analysis' }) as never);
    vi.mocked(api.getReviewHarness).mockResolvedValue({ events: [{ reviewId: 'r1', event: 'review_live_finding_titles', detail: { titles: ['Order Ownership Bypass'] }, createdAt: '' }], analysisMap: null } as never);
    vi.mocked(api.autoTest).mockResolvedValue(autoSession('testing', []) as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);

    expect(await screen.findByRole('heading', { name: /Checking sample-shop/ })).toBeInTheDocument();
    expect(await screen.findByText('Order Ownership Bypass')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Progress' })).toHaveTextContent('Find and prove problems');
  });

  it('stops both running parts', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running') as never);
    vi.mocked(api.autoTest).mockResolvedValue(autoSession('testing', []) as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(api.cancelStaticSession).toHaveBeenCalledWith('p1', 'r1');
    expect(api.cancelAutoTest).toHaveBeenCalledWith('p1', 'a1');
  });

  it('shows three active worker names and files on the normal live Code Check', async () => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running', { stage: 'model_analysis' }) as never);
    const batches = [
      ['Cart totals', 'src/cart.ts', 'src/cart.ts'],
      ['Order fulfillment', 'src/orders/fulfillment/index.ts', 'src/orders/fulfillment/index.ts'],
      ['Shipping rules', 'packages\\checkout\\src\\confirmation\\index.ts', '.../confirmation/index.ts'],
    ];
    vi.mocked(api.getReviewHarness).mockResolvedValue({
      review: { id: 'r1' },
      events: batches.map(([batchName, filePath], index) => ({
        reviewId: 'r1', event: 'review_assessment_batch_started', createdAt: '',
        detail: { batchId: `b${index}`, worker: index + 1, batchName, filePath, batchCount: 3 },
      })),
    } as never);
    const project = { id: 'p1', name: 'sample-shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    render(<CheckScreen checkId="c1" projects={[project]} onNavigate={vi.fn()} />);
    const workers = await screen.findByRole('list', { name: 'Active Code Review workers' });
    const rows = within(workers).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    batches.forEach(([batchName, filePath, label], index) => {
      expect(rows[index]).toHaveTextContent(`Worker ${index + 1} · ${batchName}`);
      expect(rows[index].lastElementChild).toHaveTextContent(label);
      if (label !== filePath) expect(rows[index].lastElementChild).toHaveAttribute('title', filePath);
    });
    expect(screen.queryByText(/parts reviewed/)).not.toBeInTheDocument();
    const codeSection = screen.getByRole('region', { name: 'Found in the code' });
    expect(within(codeSection).getByText('Problems appear here as soon as each one is confirmed.')).toBeVisible();

    const panel = within(screen.getByRole('complementary', { name: 'What Centinel knows' }));
    await userEvent.click(panel.getByRole('button', { name: 'Show the whole project' }));
    expect(panel.getByText('In progress')).toBeVisible();
    expect(panel.getByText('Critical')).toBeVisible();
    expect(panel.queryByRole('list', { name: 'Active Code Review workers' })).not.toBeInTheDocument();
  });

  it('adds validated code and browser findings as polling returns new evidence', async () => {
    vi.useFakeTimers();
    try {
      saveCheck(record());
      vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running') as never);
      const issue = { title: 'Orders check is incomplete', filePath: 'server.js', lineNumber: 76 };
      const document = { title: 'Conflicting quote rules', category: 'document', filePath: 'docs/coding-standards.md', lineNumber: 2 };
      const event = { reviewId: 'r1', event: 'review_live_finding_titles', createdAt: '' };
      const worker = { ...event, event: 'review_assessment_batch_started',
        detail: { batchId: 'b1', worker: 1, batchName: 'Orders', filePath: 'server.js' } };
      vi.mocked(api.getReviewHarness)
        .mockResolvedValueOnce({ events: [worker, { ...event, detail: { issues: [issue, document], provisional: true } }], analysisMap: null } as never)
        .mockResolvedValue({ events: [worker, { ...event, detail: { issues: [issue, issue, document] } }], analysisMap: null } as never);
      vi.mocked(api.autoTest)
        .mockResolvedValueOnce(autoSession('testing', []) as never)
        .mockResolvedValue(autoSession('testing', [failedTest, { ...failedTest, id: 't2', name: 'Other journey', state: 'blocked', reason: 'Typing into this control was not approved.' }]) as never);
      await act(async () => { render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />); });
      const workers = screen.getByRole('region', { name: 'Code review' });
      const codeSection = screen.getByRole('region', { name: 'Found in the code' });
      const browserSection = screen.getByRole('region', { name: 'Proving in the browser' });
      const file = within(workers).getByText('server.js');
      const code = within(codeSection);
      const browser = within(browserSection);
      expect(workers.compareDocumentPosition(codeSection)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(codeSection.compareDocumentPosition(browserSection)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(code.queryByText(issue.title)).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Document Issues' })).not.toBeInTheDocument();
      expect(browser.queryByRole('heading', { name: /Found in the browser/ })).not.toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(within(workers).getByText('server.js')).toBe(file);
      expect(code.getByText(issue.title)).toHaveTextContent('server.js:76');
      expect(code.getByText('· 1')).toBeInTheDocument();
      const documentIssues = screen.getByRole('region', { name: 'Document Issues' });
      expect(within(documentIssues).getByText(document.title)).toHaveTextContent('docs/coding-standards.md:2');
      expect(code.queryByText(document.title)).not.toBeInTheDocument();
      expect(browser.getByRole('heading', { name: 'Found in the browser · 1' })).toBeInTheDocument();
      expect(browser.getByText('Typing into this control was not approved.')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['pending_approval', 'cancelled'])('shows saved document defects for %s and hides unchecked governance', async status => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession(status) as never);
    vi.mocked(api.getReviewEvidenceSufficiency).mockResolvedValue({ projectId: 'p1', reviewId: 'r1', governance: { scopeComplete: false, categories: [{
      kind: 'design', presence: 'provided', quality: 'unchecked', items: [{ verdict: 'unchecked', document: { path: 'docs/design.md', line: 3 } }],
    }] } } as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([finding, { ...finding, id: 'f2', title: 'Conflicting quote rules',
      category: 'document', filePath: 'docs/coding-standards.md', lineNumber: 2 }] as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);

    const documentIssues = await screen.findByRole('region', { name: 'Document Issues' });
    expect(within(documentIssues).getByRole('button', { name: /Conflicting quote rules/ })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Found in code' })).queryByText('Conflicting quote rules')).not.toBeInTheDocument();
    expect(screen.queryByText('Document-related concerns')).not.toBeInTheDocument();
    expect(screen.queryByText(/Unchecked.*design\.md/)).not.toBeInTheDocument();
  });

  it('shows a missing standards gap when reopening a completed Check that also found code issues', async () => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('pending_approval') as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([finding] as never);
    vi.mocked(api.getReviewEvidenceSufficiency).mockResolvedValue({ projectId: 'p1', reviewId: 'r1', enabledStandardRuleCount: 0,
      gaps: [], governance: { scopeComplete: false, categories: [{ kind: 'standards', presence: 'missing', quality: 'unchecked', items: [] }] },
    } as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);

    expect(await screen.findByText(/Coding standards are missing from the reviewed sources/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Found in code' })).toBeInTheDocument();
  });

  it('keeps saved findings available without a verification warning in Check and Project', async () => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('pending_approval', { coverage: 'partial' }) as never);
    const citation = (referenceIndex: number, filePath: string, lineNumber: number, match: string, score: number) =>
      ({ referenceIndex, filePath, lineNumber, match, score });
    vi.mocked(api.listStaticFindings).mockResolvedValue([{
      ...finding,
      location: { sourceLocator: { citationEvidence: {
        verification: 'needs_verification', reason: 'source_match', candidates: [
          citation(0, 'src/orders.js', 30, 'approximate', 85),
          citation(1, 'src/orders.js', 37, 'exact', 100),
          citation(2, 'server.js', 76, 'exact', 100),
          citation(2, 'other.js', 40, 'relocated_exact', 80),
          citation(3, 'server.js', 78, 'relocated_exact', 95),
        ],
      } } },
    }, { ...finding, id: 'f2', title: 'Finding with verified citation' }] as never);
    const project = { id: 'p1', name: 'sample-shop', description: '', workspacePath: '', createdAt: '', updatedAt: '' };
    const user = userEvent.setup();
    await act(async () => { render(<CheckScreen checkId="c1" projects={[project]} onNavigate={vi.fn()} />); });

    const check = within(await screen.findByRole('region', { name: 'Found in code' }));
    const issue = await check.findByRole('button', { name: /Orders open without sign-in/ });
    if (issue.getAttribute('aria-expanded') === 'false') await user.click(issue);
    expect(check.getByText('Review evidence')).toBeVisible();
    expect(check.queryByText(/needs verification/i)).not.toBeInTheDocument();
    await user.click(check.getByRole('button', { name: /Finding with verified citation/ }));
    expect(check.queryByText('Source reference needs verification')).not.toBeInTheDocument();

    const panel = within(screen.getByRole('complementary', { name: 'What Centinel knows' }));
    await user.click(panel.getByRole('button', { name: 'Show the whole project' }));
    await user.click(panel.getByText('Orders open without sign-in'));
    expect(panel.queryByText(/needs verification/i)).not.toBeInTheDocument();
  });

  it('keeps the document category hidden when the saved review has only unchecked governance', async () => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('pending_approval') as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([]);
    vi.mocked(api.getReviewEvidenceSufficiency).mockResolvedValue({ projectId: 'p1', reviewId: 'r1', governance: { scopeComplete: false, categories: [{
      kind: 'standards', presence: 'provided', quality: 'unchecked', items: [{ verdict: 'unchecked', document: { path: 'docs/coding-standards.md', line: 2 } }],
    }] } } as never);
    await act(async () => { render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />); });

    expect(api.getReviewEvidenceSufficiency).toHaveBeenCalledWith('p1', 'r1');
    expect(screen.getByRole('heading', { name: 'No problems found.' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Document Issues' })).not.toBeInTheDocument();
    expect(screen.queryByText('Document-related concerns')).not.toBeInTheDocument();
  });

  it('shows the saved pause reason without a link to the retired Review page', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue({
      ...reviewSession('blocked', { stage: 'provider_paused' }), failureReason: 'Paused: the Model Provider reached its usage limit.',
    } as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([]);
    vi.mocked(api.autoTest).mockResolvedValue(autoSession('testing', []) as never);
    const navigate = vi.fn();
    render(<CheckScreen checkId="c1" onNavigate={navigate} />);
    expect(await screen.findByText('Code review paused')).toBeInTheDocument();
    expect(screen.getByText('Paused: the Model Provider reached its usage limit.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open review' })).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows the browser startup error while code review continues', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running') as never);
    vi.mocked(api.autoTest).mockResolvedValue({
      ...autoSession('failed', []), error: { reason: 'exited', message: 'The app stopped while starting (exit code 1).' },
    } as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    expect(await screen.findByText('Browser check blocked before startup')).toBeInTheDocument();
    expect(screen.getByText('The app stopped while starting (exit code 1).')).toBeInTheDocument();
    expect(await screen.findByText('This check switched to Code only.')).toBeInTheDocument();
    expect(getCheck('c1')).toMatchObject({ mode: 'code', requestedMode: 'both', phase: 'running', reviewId: 'r1', autoTestId: 'a1' });
    expect(api.cancelStaticSession).not.toHaveBeenCalled();
  });

  it('pauses a browser-only check after a startup failure and keeps manual retry available', async () => {
    saveCheck(record({ mode: 'browser', reviewId: undefined, folder: 'C:/work/shop' }));
    vi.mocked(api.autoTest).mockImplementation(async (_, id) => (id === 'a1'
      ? { ...autoSession('failed', []), error: { reason: 'tool_missing', message: 'Python is missing.' } }
      : { ...autoSession('starting', []), id }) as never);
    vi.mocked(api.startAutoTest).mockResolvedValue({ ...autoSession('starting', []), id: 'a2' } as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'The check is paused.' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry browser startup' }));
    expect(api.startAutoTest).toHaveBeenCalledWith('p1', { folder: 'C:/work/shop', startupPermission: 'auto' });
    expect(getCheck('c1')).toMatchObject({ autoTestId: 'a2', phase: 'running' });
  });

  it('retries an interrupted browser lane without restarting the code review', async () => {
    saveCheck(record({ folder: 'C:/work/shop' }));
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running') as never);
    vi.mocked(api.autoTest).mockImplementation(async (_, id) => (id === 'a1'
      ? { ...autoSession('failed', []), launch: { url: 'http://localhost:3000' }, error: { reason: 'interrupted', message: 'The browser run was interrupted.' } }
      : { ...autoSession('starting', []), id }) as never);
    vi.mocked(api.startAutoTest).mockResolvedValue({ ...autoSession('starting', []), id: 'a2' } as never);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry browser tests' }));
    expect(api.startAutoTest).toHaveBeenCalledExactlyOnceWith('p1', { folder: 'C:/work/shop', startupPermission: 'auto' });
    expect(getCheck('c1')).toMatchObject({ autoTestId: 'a2', phase: 'running', reviewId: 'r1', mode: 'both' });
    expect(api.cancelStaticSession).not.toHaveBeenCalled();
  });

  it('shows the discovered command and sends the selected startup answer', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('running') as never);
    vi.mocked(api.autoTest).mockResolvedValue({ ...autoSession('starting', []),
      startupQuestion: { id: 'q1', command: 'npm ci', packages: ['vite', 'react'], packageCount: 2 },
    } as never);
    vi.mocked(api.answerAutoTestStartup).mockResolvedValue({ accepted: true });
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    const dialog = within(await screen.findByRole('dialog', { name: 'Install dependencies to start the app?' }));
    expect(dialog.getByText(/npm ci/)).toHaveTextContent('vite react');
    expect(dialog.getByRole('radio', { name: /recommended/ })).toBeChecked();
    await userEvent.click(dialog.getByRole('radio', { name: 'Pause browser testing' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(api.answerAutoTestStartup).toHaveBeenCalledWith('p1', 'a1', 'q1', 'skip');
    expect(getCheck('c1')).toMatchObject({ phase: 'running', reviewId: 'r1' });
  });

  it('switches to Result when both parts finish, opens the top problem and records the outcome', async () => {
    saveCheck(record());
    vi.mocked(api.getStaticSession).mockResolvedValue(reviewSession('completed') as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([{
      ...finding, evidenceText: 'return orders.get(id)', recommendation: 'Check the order owner.',
    }] as never);
    vi.mocked(api.autoTest).mockResolvedValue(autoSession('completed') as never);
    vi.mocked(api.dynamicRunSteps).mockResolvedValue({
      runId: 'run-1', state: 'finished', verdict: 'failed', reason: null, truncated: false, finalScreenshot: true,
      steps: [{ step: 1, action: 'click', target: 'Add to cart', page: '/', result: 'success', error: null, typedLength: null, screenshot: false }],
    } as never);
    const onNavigate = vi.fn();
    render(<CheckScreen checkId="c1" onNavigate={onNavigate} />);

    expect(await screen.findByRole('heading', { name: '2 problems found. 1 proven in the browser.' })).toBeInTheDocument();
    const proven = screen.getByRole('region', { name: 'Proven in the browser' });
    expect(within(proven).getByText('This was not shown on the page.')).toBeInTheDocument();
    expect(within(proven).getByText('server.js', { selector: 'code' })).toBeInTheDocument();
    expect(within(proven).getByText('AI explanation')).toBeInTheDocument();
    expect(await within(proven).findByText('Clicked Add to cart')).toBeInTheDocument();
    expect(within(proven).getByRole('button', { name: 'Screenshot' })).toBeInTheDocument();
    expect(within(proven).queryByRole('button', { name: 'Replay the test' })).not.toBeInTheDocument();
    expect(within(proven).queryByRole('button', { name: 'Open the code' })).not.toBeInTheDocument();
    const details = within(screen.getByRole('navigation', { name: 'Details' }));
    expect(details.queryByRole('button', { name: 'Code review' })).not.toBeInTheDocument();
    expect(details.queryByRole('button', { name: 'Browser tests' })).not.toBeInTheDocument();
    expect(details.queryByRole('button', { name: 'Requirements' })).not.toBeInTheDocument();
    expect(details.getByRole('button', { name: 'Project' })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();

    const code = screen.getByRole('region', { name: 'Found in code' });
    expect(within(code).getByText('Critical')).toBeInTheDocument();
    expect(within(code).queryByText('Browser')).not.toBeInTheDocument();
    const problem = within(code).getByRole('button', { name: /Orders open without sign-in/ });
    await userEvent.click(problem);
    expect(problem).toHaveAttribute('aria-expanded', 'true');
    expect(within(code).getAllByText('server.js:76')).toHaveLength(1);
    expect(within(code).getByText('return orders.get(id)', { selector: 'pre' })).toBeInTheDocument();
    expect(within(code).getByText('Suggested fix')).toBeInTheDocument();
    expect(within(code).getByText('Check the order owner.')).toBeInTheDocument();
    expect(getCheck('c1')).toMatchObject({ phase: 'done', problemCount: 2 });
  });

  it('keeps the blocking reason visible above the final measurements', async () => {
    saveCheck(record({ mode: 'code', autoTestId: undefined }));
    vi.mocked(api.getStaticSession).mockResolvedValue({
      ...reviewSession('blocked'), failureReason: 'The required repository snapshot is missing.',
    } as never);
    vi.mocked(api.listStaticFindings).mockResolvedValue([]);
    render(<CheckScreen checkId="c1" onNavigate={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'The check stopped before it finished.' })).toBeInTheDocument();
    expect(screen.getByText('Code review blocked')).toBeInTheDocument();
    expect(screen.getByText('The required repository snapshot is missing.', { exact: true })).toBeInTheDocument();
  });

  it('explains a check that could not start and offers a new one', async () => {
    saveCheck(record({ phase: 'failed', reviewId: undefined, autoTestId: undefined, error: 'No readable files were found in the project, so nothing could be reviewed.' }));
    const onNavigate = vi.fn();
    render(<CheckScreen checkId="c1" onNavigate={onNavigate} />);
    expect(screen.getByRole('heading', { name: 'The check could not start.' })).toBeInTheDocument();
    expect(screen.getByText('No readable files were found in the project, so nothing could be reviewed.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start a new check' }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'new-check' });
  });

  it('says when the check is not on this device', () => {
    render(<CheckScreen checkId="missing" onNavigate={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'This check is not on this device' })).toBeInTheDocument();
  });
});
