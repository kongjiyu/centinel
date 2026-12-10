import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { listChecks, resetCheckStore, saveCheck } from '../../check/store';
import { readConversationDraft, writeConversationDraft } from '../../check/conversation';
import type { ConversationRequest } from '../../check/conversationTypes';
import type { Finding, Project, Screen, StaticSession } from '../../types';
import { ProjectConversationScreen } from './ProjectConversationScreen';
import { CheckScreen } from '../check/CheckScreen';
import { save } from '@tauri-apps/api/dialog';
import { writeTextFile } from '@tauri-apps/api/fs';

vi.mock('@tauri-apps/api/dialog', () => ({ save: vi.fn() }));
vi.mock('@tauri-apps/api/fs', () => ({ writeTextFile: vi.fn() }));

vi.mock('../../api/client', () => ({ api: {
  autoTests: vi.fn(), getConnectedSourceStatus: vi.fn().mockResolvedValue({ connected: true, sources: [] }), autoTest: vi.fn(), listArtifacts: vi.fn(), getArtifactContent: vi.fn(), listStaticSessions: vi.fn(), listStaticFindings: vi.fn(),
  listRequirements: vi.fn(), listConnectedSources: vi.fn(), getStaticSession: vi.fn(), getReviewHarness: vi.fn(), conversationRequests: vi.fn(), retryStaticSession: vi.fn(),
  sendConversationRequest: vi.fn(), conversationRequest: vi.fn(), confirmConversationRequest: vi.fn(), cancelConversationRequest: vi.fn(), skipConversationQuestion: vi.fn(), answerConversationQuestion: vi.fn(), startAutoTest: vi.fn(), exportProjectReport: vi.fn(), getReviewTraceability: vi.fn(),
} }));
const project: Project = { id: '11111111-1111-4111-8111-111111111111', name: 'Sample shop', description: '', workspacePath: '/shop', createdAt: '', updatedAt: '' };
const reviewId = '22222222-2222-4222-8222-222222222222';
const findingId = '33333333-3333-4333-8333-333333333333';
let ownerNumber = 0;
const testOwner = () => `owner-${ownerNumber}`;
const accepted = (input: ConversationRequest['input']): ConversationRequest => ({
  id: input.id, input, ownerId: testOwner(), projectId: project.id, inputHash: 'fixture', revision: 1, policyVersion: 'fixture',
  state: 'accepted', createdAt: '2026-11-18T02:00:00Z', updatedAt: '2026-11-18T02:00:00Z', events: [],
});
function Workspace() {
  const [route, navigate] = useState<Screen>({ name: 'project', projectId: project.id });
  // Stands in for the app sidebar's Checks list, the way to a check's own page.
  const openCheck = <button type="button" onClick={() => navigate({ name: 'check', checkId: 'check-one' })}>Open Order Access</button>;
  return route.name === 'check' ? <>{openCheck}<CheckScreen checkId={route.checkId} projects={[project]} onNavigate={navigate} /></>
    : <>{openCheck}<ProjectConversationScreen project={project} projects={[project]} onNavigate={navigate} /></>;
}
async function returnToConversation(user: ReturnType<typeof userEvent.setup>) {
  const back = await screen.findByRole('button', { name: 'Back to the conversation' });
  await user.click(back);
}
beforeEach(() => {
  vi.resetAllMocks(); resetCheckStore(); localStorage.clear(); sessionStorage.clear();
  vi.mocked(api.getConnectedSourceStatus).mockResolvedValue({ connected: true, sources: [] } as never);
  ownerNumber++;
  sessionStorage.setItem('centinel:supabase-user-id', testOwner());
  const review = { id: reviewId, projectId: project.id, name: 'Checkout review', status: 'completed', progressJson: '{}',
    createdAt: '2026-11-18T01:00:00Z', updatedAt: '2026-11-18T01:10:00Z' } as StaticSession;
  vi.mocked(api.autoTests).mockResolvedValue([]);
  vi.mocked(api.listArtifacts).mockResolvedValue([]);
  vi.mocked(api.listConnectedSources).mockResolvedValue([]);
  vi.mocked(api.listRequirements).mockResolvedValue([]);
  vi.mocked(api.getReviewTraceability).mockResolvedValue({ sessionId: reviewId, projectId: project.id, status: 'available',
    records: [{ requirementId: 'req-1', title: 'Only owners can read orders', description: '', category: '', state: 'complete',
      mappingIds: [], sourceArtifactIds: [], confidence: 1, capturedAt: review.createdAt }], summary: null });
  vi.mocked(api.listStaticSessions).mockResolvedValue([review]);
  vi.mocked(api.getStaticSession).mockResolvedValue(review);
  vi.mocked(api.getReviewHarness).mockResolvedValue(null as never);
  vi.mocked(api.listStaticFindings).mockResolvedValue([{ id: findingId, projectId: project.id, sessionId: reviewId, title: 'Order ownership check is missing',
    status: 'new', riskLevel: 'high', description: 'Another account can retrieve an order.', evidenceText: 'return orders.get(id)', recommendation: 'Validate the owner.',
    filePath: 'orders.ts', lineNumber: 12, requirementId: 'req-1' } as Finding]);
  vi.mocked(api.conversationRequests).mockResolvedValue([]);
  vi.mocked(api.conversationRequest).mockRejectedValue(Object.assign(new Error('Conversation request unavailable.'), { status: 404 }));
  saveCheck({ id: 'check-one', projectId: project.id, projectName: project.name, title: 'Order Access', reviewId,
    createdAt: review.createdAt, updatedAt: review.updatedAt, mode: 'code', phase: 'done', documents: [], focus: 'Review orders', notes: [] });
});

it('puts source assessment before Check actions and shows only confirmed source gaps', async () => {
  const id = '66666666-6666-4666-8666-666666666666';
  const at = '2026-11-18T02:00:04Z';
  const running: ConversationRequest = { ...accepted({ id, text: 'Review catalogue', mode: 'code', permission: 'auto', references: [] }),
    state: 'running', readiness: { state: 'checking' }, events: [{ at, stage: 'checking_project_sources' }] };
  vi.mocked(api.conversationRequests).mockResolvedValue([running]);
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const working = await screen.findByRole('button', { name: /Working for.*Checking project sources/ });
  const turn = within(working.closest('.pc-conversation-request') as HTMLElement);
  await user.click(working);
  expect(turn.getByRole('list', { name: 'Saved activity' })).toHaveTextContent('Checking project sources');
  expect(turn.queryByText('Started the Code Review')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Readiness' })).not.toBeInTheDocument();

  vi.mocked(api.conversationRequests).mockResolvedValue([{ ...running, revision: 2, state: 'completed', action: 'code', reviewId,
    readiness: { state: 'completed', missing: ['requirements', 'design'] },
    events: [...running.events, { at, stage: 'checked_project_sources' }, { at, stage: 'child_admitted' }] }]);
  await user.click(await turn.findByRole('button', { name: /Worked for/, expanded: false }, { timeout: 4000 }));
  const activity = turn.getByRole('list', { name: 'Saved activity' });
  const text = activity.textContent ?? '';
  expect(text.indexOf('Checked project sources')).toBeLessThan(text.indexOf('Started the Code Review'));
  expect(activity).toHaveTextContent('Requirements are missing');
  expect(activity).toHaveTextContent('Design documentation is missing');
  expect(activity).not.toHaveTextContent('Coding standards are missing');
  expect(screen.queryByText('Assessment is current.')).not.toBeInTheDocument();
});

it.each([
  { status: 'cancelled', stage: 'cancelled', providerPaused: false },
  { status: 'blocked', stage: 'freezing_sources', providerPaused: false },
  { status: 'blocked', stage: 'provider_paused', providerPaused: true },
] as const)('opens the queued retry from $stage in Project Overview', async ({ status, stage, providerPaused }) => {
  const original = await api.getStaticSession(project.id, reviewId);
  const parent = { ...original, status, progressJson: JSON.stringify({ stage }) };
  const child = { ...original, id: 'retried-review', name: 'Retry of Checkout review', status: 'queued' as const };
  vi.mocked(api.getStaticSession).mockImplementation(async (_project, id) => id === child.id ? child : parent);
  vi.mocked(api.retryStaticSession).mockResolvedValue(child);
  function Project() {
    const [selected, setSelected] = useState(reviewId);
    return <ProjectConversationScreen key={selected} reviewId={selected} project={project} projects={[project]}
      onNavigate={next => { if (next.name === 'project' && next.reviewId) setSelected(next.reviewId); }} />;
  }
  render(<Project />);
  await userEvent.click(await screen.findByRole('button', { name: 'Retry the code review' }));
  await waitFor(() => expect(api.getStaticSession).toHaveBeenCalledWith(project.id, child.id));
  expect(api.retryStaticSession).toHaveBeenCalledWith(project.id, reviewId, {
    refreshSourceManifest: !providerPaused, idempotencyKey: expect.any(String), ...(providerPaused ? { resumeProviderPause: true } : {}),
  });
  expect(await within(screen.getByRole('complementary', { name: 'What Centinel knows' })).findByText(child.name)).toBeInTheDocument();
  expect(listChecks()).toEqual(expect.arrayContaining([
    expect.objectContaining({ reviewId }), expect.objectContaining({ reviewId: child.id }),
  ]));
});

it('moves Stop to the composer while Centinel works and keeps the draft through cancellation', async () => {
  const id = '66666666-6666-4666-8666-666666666666';
  const running = { ...accepted({ id, text: 'Explain the catalogue.', mode: 'browser', permission: 'auto', references: [] }), state: 'planning' } as const;
  vi.mocked(api.conversationRequests).mockResolvedValue([running]);
  vi.mocked(api.cancelConversationRequest).mockResolvedValue({ ...running, revision: 2, state: 'cancelled' });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const stop = await screen.findByRole('button', { name: 'Stop Centinel' });
  expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  expect(screen.getByText(/^Working for/).parentElement?.querySelector('.ci.ci-spin')).toBeInTheDocument();
  const draft = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(draft, 'Keep this draft{Enter}');
  expect(api.sendConversationRequest).not.toHaveBeenCalled();
  await user.click(stop);
  expect(api.cancelConversationRequest).toHaveBeenCalledWith(project.id, id);
  expect(await screen.findByRole('button', { name: 'Send' })).toBeInTheDocument();
  expect(draft).toHaveValue('Keep this draft');
});

it('opens an earlier check in the panel and formats its reviewed time in local time', async () => {
  const original = await api.getStaticSession(project.id, reviewId);
  const earlier = { ...original, id: 'earlier-review', name: 'Earlier catalog review',
    configJson: '{"scopeMode":"focused"}', createdAt: new Date(2026, 8, 3, 0, 4).toISOString() };
  vi.mocked(api.getStaticSession).mockImplementation(async (_, id) => id === earlier.id ? earlier : original);
  saveCheck({ id: 'earlier-check', projectId: project.id, projectName: project.name, title: earlier.name,
    reviewId: earlier.id, createdAt: earlier.createdAt, updatedAt: earlier.createdAt,
    mode: 'code', phase: 'done', problemCount: 1, documents: [], focus: '', notes: [] });

  const user = userEvent.setup();
  render(<ProjectConversationScreen project={project} projects={[project]} onNavigate={vi.fn()} />);
  const panel = within(await screen.findByRole('complementary', { name: 'What Centinel knows' }));
  const history = within(await panel.findByRole('region', { name: 'Checks' }));
  const earlierCheck = history.getByRole('button', { name: /3.*1 problem$/ });
  earlierCheck.focus();
  await user.keyboard('{Enter}');

  const review = within(await panel.findByRole('region', { name: 'Review' }));
  expect(await review.findByText('03 Sep 2026 00:04')).toHaveAttribute('datetime', earlier.createdAt);
  expect(review.queryByText('Scope')).not.toBeInTheDocument();
  expect(review.queryByText('Focused review')).not.toBeInTheDocument();
  expect(panel.getByText(earlier.name)).toBeInTheDocument();
});

it('expands an attached saved Check inline without a device-local Check index entry', async () => {
  const historicalReviewId = '44444444-4444-4444-8444-444444444444';
  const historical = { id: historicalReviewId, projectId: project.id, name: 'Earlier catalogue review', status: 'completed',
    progressJson: '{}', createdAt: '2026-11-17T01:00:00Z', updatedAt: '2026-11-17T01:10:00Z' } as StaticSession;
  vi.mocked(api.getStaticSession).mockImplementation(async (_project, id) => id === historicalReviewId ? historical : {
    ...historical, id: reviewId, name: 'Checkout review',
  });
  const id = '55555555-5555-4555-8555-555555555555';
  const request = accepted({ id, text: 'Explain the attached Check', mode: 'code', permission: 'auto',
    references: [{ reviewId: historicalReviewId }] });
  vi.mocked(api.conversationRequests).mockResolvedValue([{ ...request, action: 'explain', state: 'completed',
    explanation: { hasMore: false, sections: [{ evidenceId: `review:${historicalReviewId}`, presentation: 'check',
      title: historical.name, check: { mode: 'code', code: { status: 'completed', problemCount: 0 } } }] } }]);
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const saved = await screen.findByRole('region', { name: `Check ${historical.name}` });
  const toggle = within(saved).getByRole('button', { name: /Earlier catalogue review/ });
  await user.click(toggle);
  await waitFor(() => expect(api.getStaticSession).toHaveBeenCalledWith(project.id, historicalReviewId));
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByRole('button', { name: 'Back to the conversation' })).not.toBeInTheDocument();
});

it('opens a saved card, keeps the result while typing, attaches a problem and returns after acknowledged Send', async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(await screen.findByRole('region', { name: 'Check Order Access' }));
  expect(card.getByText('Code', { exact: true })).toBeInTheDocument();
  expect(card.getByText('Found in code')).toBeInTheDocument();
  expect(card.queryByText('Proven in the browser')).toBeNull();
  await user.click(card.getByRole('button', { name: 'View' }));
  expect(await screen.findByRole('button', { name: 'Back to the conversation' })).toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'What Centinel knows' })).toHaveClass('is-open');
  // The panel holds the check page's features, so there is no separate Open full Check (25 Nov 2026).
  expect(screen.queryByRole('button', { name: 'Open full Check' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Open Order Access' }));
  expect(await screen.findByRole('button', { name: 'Remove check Order Access' })).toBeInTheDocument();
  const prompt = screen.getByRole('textbox', { name: 'Follow-up check' });
  await user.type(prompt, 'Explain @ownership');
  const problems = within(screen.getByRole('region', { name: 'Problems' }));
  await user.click(await problems.findByRole('button', { name: 'Order ownership check is missing' }));
  expect(screen.getByRole('button', { name: 'Remove problem Order ownership check is missing' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /problem.*found/i })).toBeInTheDocument();
  vi.mocked(api.sendConversationRequest).mockRejectedValueOnce(new Error('Connection lost'));
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  expect(await screen.findByText('Connection lost')).toBeInTheDocument();
  expect(prompt).toHaveValue('Explain ');
  const first = vi.mocked(api.sendConversationRequest).mock.calls[0][1];
  expect(first.references).toContainEqual({ reviewId, findingId });
  vi.mocked(api.conversationRequest).mockRejectedValueOnce(new Error('Could not check the saved request'));
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  await screen.findByText('Could not check the saved request');
  expect(prompt).toHaveValue('Explain ');
  expect(api.sendConversationRequest).toHaveBeenCalledOnce();
  vi.mocked(api.sendConversationRequest).mockResolvedValueOnce(accepted(first));
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  await screen.findByRole('region', { name: 'Conversation about Sample shop' });
  expect(api.conversationRequest).toHaveBeenCalledWith(project.id, first.id);
  expect(vi.mocked(api.sendConversationRequest).mock.calls[1][1].id).toBe(first.id);
  expect(readConversationDraft(project.id)).toMatchObject({ text: '', checkIds: [], problems: [] });
  expect(readConversationDraft(project.id, 'check-one').text).toBe('');
  expect(screen.getByRole('region', { name: 'Check Order Access' })).toBeInTheDocument();
});

it('keeps Project follow-ups attachment-free until a saved Check is chosen', async () => {
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_, input) => ({
    ...accepted(input), state: 'completed', action: 'explain', reply: 'Saved answer',
  }));
  const user = userEvent.setup();
  const view = render(<Workspace />);
  await user.click(screen.getByRole('button', { name: 'Open Order Access' }));
  await user.type(await screen.findByRole('textbox', { name: 'Follow-up check' }), 'Explain this check');
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  let prompt = await screen.findByRole('textbox', { name: 'Message to Centinel' });
  expect(api.sendConversationRequest).toHaveBeenNthCalledWith(1, project.id, expect.objectContaining({
    references: [expect.objectContaining({ checkId: 'check-one', reviewId })],
  }));

  await user.type(prompt, 'What is the project called?');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(prompt).toHaveValue(''));
  expect(api.sendConversationRequest).toHaveBeenNthCalledWith(2, project.id, expect.objectContaining({ references: [] }));

  await user.type(prompt, 'what scope does this check covered');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('heading', { name: 'Which Check do you mean?' })).toBeVisible();
  expect(api.sendConversationRequest).toHaveBeenCalledTimes(2);
  expect(readConversationDraft(project.id).checkIds).toEqual([]);

  view.unmount();
  render(<Workspace />);
  await returnToConversation(user);
  prompt = await screen.findByRole('textbox', { name: 'Message to Centinel' });
  expect(prompt).toHaveValue('what scope does this check covered');
  expect(screen.queryByRole('button', { name: 'Remove check Order Access' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.click(await screen.findByRole('button', { name: 'Use this Check' }));
  expect(api.sendConversationRequest).toHaveBeenNthCalledWith(3, project.id, expect.objectContaining({
    references: [expect.objectContaining({ checkId: 'check-one', reviewId })],
  }));
});

it('respects removing the attached Check from a Check page message', async () => {
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_, input) => accepted(input));
  const user = userEvent.setup();
  render(<Workspace />);
  await user.click(screen.getByRole('button', { name: 'Open Order Access' }));
  await user.click(await screen.findByRole('button', { name: 'Remove check Order Access' }));
  await user.type(screen.getByRole('textbox', { name: 'Follow-up check' }), 'What did this check cover?');
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  expect(api.sendConversationRequest).toHaveBeenCalledWith(project.id, expect.objectContaining({ references: [] }));
});

it('recovers an accepted message after a lost acknowledgement and restart without posting twice', async () => {
  vi.mocked(api.sendConversationRequest).mockRejectedValueOnce(new Error('Connection lost'));
  const user = userEvent.setup();
  const view = render(<Workspace />);
  await returnToConversation(user);
  const prompt = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(prompt, 'What is this project called?');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Connection lost');
  const [projectId, input] = vi.mocked(api.sendConversationRequest).mock.calls[0];
  expect(input).toMatchObject({ mode: 'browser', references: [] });
  expect(api.startAutoTest).not.toHaveBeenCalled();
  view.unmount();
  sessionStorage.clear();
  sessionStorage.setItem('centinel:supabase-user-id', testOwner());
  vi.mocked(api.conversationRequest).mockResolvedValue({ ...accepted(input), state: 'completed', reply: 'Sample shop.' });
  render(<Workspace />);
  await returnToConversation(user);
  expect(await screen.findByText('Sample shop.')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Message to Centinel' })).toHaveValue('');
  expect(api.conversationRequest).toHaveBeenCalledWith(projectId, input.id);
  expect(api.sendConversationRequest).toHaveBeenCalledOnce();
});

it('restores an unsent project draft only for its original account after session storage resets', async () => {
  writeConversationDraft(project.id, { text: 'Explain this problem', checkIds: [], problems: [{ label: 'Order ownership', reference: { reviewId, findingId } }] });
  sessionStorage.clear();
  sessionStorage.setItem('centinel:supabase-user-id', 'another-owner');
  expect(readConversationDraft(project.id).text).toBe('');
  sessionStorage.setItem('centinel:supabase-user-id', testOwner());
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  expect(screen.getByRole('textbox', { name: 'Message to Centinel' })).toHaveValue('Explain this problem');
  expect(screen.getByRole('button', { name: 'Remove problem Order ownership' })).toBeInTheDocument();
});

it('keeps a saved question above the composer and adds the answer only after saving it', async () => {
  const question = { id: 'question-1', createdAt: '2026-11-18T02:00:00Z',
    text: 'I can run a browser review focused on the order feature, but I need one detail: what should I verify in the order flow?',
    options: ['Review the code', 'Test in the browser'] };
  const legacy = { ...accepted({ id: 'older-question', text: 'Can you verify the result?', mode: 'both', permission: 'ask', references: [] }),
    state: 'completed' as const, action: 'clarify' as const, reply: question.text, questionOptions: [...question.options], pendingQuestionId: question.id, questions: [question] };
  const answered = { ...legacy, selectedOption: 1, revision: 2, pendingQuestionId: undefined,
    questions: [{ ...question, answer: { kind: 'option' as const, text: 'Test in the browser', selectedOption: 1, automatic: false, answeredAt: '2026-11-18T02:01:00Z' } }] };
  vi.mocked(api.conversationRequests).mockResolvedValue([legacy]);
  vi.mocked(api.answerConversationQuestion).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(answered);
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = await screen.findByRole('region', { name: 'What should I verify in the order flow?' });
  expect(screen.getAllByText(/what should I verify in the order flow\?/i)).toHaveLength(1);
  expect(within(card).getByRole('radio', { name: 'Review the code (Recommended)' })).toBeVisible();
  expect(within(card).getByRole('radio', { name: 'Test in the browser' })).toBeVisible();
  expect(within(card).queryByText(/Centinel has a question|For:|Choose this answer|I need one detail/)).not.toBeInTheDocument();
  expect(card.closest('.pc-thread')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  const composer = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(composer, 'Draft while answering');
  expect(composer).toHaveValue('Draft while answering');
  const others = within(card).getByRole('radio', { name: 'Other option' });
  await user.click(others);
  const preference = within(card).getByRole('textbox', { name: 'Your preference' });
  expect(others.parentElement).toContainElement(preference);
  expect(preference).toHaveAttribute('placeholder', 'Say Anything');
  expect(within(card).getByRole('button', { name: 'Send' })).toBeDisabled();
  await user.type(preference, 'Verify the confirmation screen');
  expect(within(card).getByRole('button', { name: 'Send' })).toBeEnabled();
  await user.click(within(card).getByRole('radio', { name: 'Test in the browser' }));
  expect(preference).not.toBeInTheDocument();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('The answer could not be saved.');
  expect(screen.queryByLabelText('Quoted question')).toBeNull();
  await user.click(within(card).getByRole('button', { name: 'Send' }));
  const quote = await screen.findByLabelText('Quoted question');
  const answer = quote.closest('.pc-user-message')!;
  expect(quote).toHaveTextContent(question.text);
  expect(within(answer as HTMLElement).getByText('Test in the browser')).toBeVisible();
  expect(quote.compareDocumentPosition(answer.querySelector('.pc-user-text')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'What should I verify in the order flow?' })).toBeNull();
  expect(api.answerConversationQuestion).toHaveBeenLastCalledWith(project.id, legacy.id, {
    revision: legacy.revision, questionId: question.id, answer: { kind: 'option', selectedOption: 1 }, askFirst: false,
  });
  expect(api.confirmConversationRequest).not.toHaveBeenCalled();
});

it('renders the agent’s contextual choices and a custom answer for attached evidence', async () => {
  const text = 'What should I do about the sign-in evidence?';
  const question = { id: 'evidence-question', createdAt: '2026-11-18T02:00:00Z', text,
    options: ['Explain the sign-in error', 'Suggest safer error handling', 'Plan a signed-out Browser check'] };
  const record = { ...accepted({ id: 'evidence-request', text: 'Run a browser check for this issue.',
    mode: 'both', permission: 'ask', references: [{ reviewId, findingId }] }),
    state: 'completed' as const, action: 'clarify' as const, reply: text, pendingQuestionId: question.id, questions: [question] };
  const answer = { kind: 'custom' as const, text: 'Summarize the evidence.' };
  vi.mocked(api.conversationRequests).mockResolvedValue([record]);
  vi.mocked(api.answerConversationQuestion).mockResolvedValue({ ...record, revision: record.revision + 1, pendingQuestionId: undefined,
    questions: [{ ...question, answer: { ...answer, automatic: false, answeredAt: '2026-11-18T02:01:00Z' } }] });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(await screen.findByRole('region', { name: text }));
  expect(card.getAllByRole('radio')).toEqual([
    card.getByRole('radio', { name: 'Explain the sign-in error (Recommended)' }),
    card.getByRole('radio', { name: 'Suggest safer error handling' }),
    card.getByRole('radio', { name: 'Plan a signed-out Browser check' }),
    card.getByRole('radio', { name: 'Other option' }),
  ]);
  await user.click(card.getByText('Other option'));
  const field = card.getByRole('textbox', { name: 'Your preference' });
  expect(field).toHaveAttribute('type', 'text');
  expect(field).toHaveFocus();
  expect(card.getByRole('button', { name: 'Send' })).toBeDisabled();
  await user.keyboard('{Enter}');
  expect(api.answerConversationQuestion).not.toHaveBeenCalled();
  await user.keyboard('Summarize the evidence.{Enter}');
  expect(api.answerConversationQuestion).toHaveBeenCalledOnce();
  expect(api.answerConversationQuestion).toHaveBeenCalledWith(project.id, record.id, expect.objectContaining({ questionId: question.id, answer }));
  expect(api.sendConversationRequest).not.toHaveBeenCalled();
});

it.each([
  { message: 'order page conduct review will do no need browser check', expected: { mode: 'code', references: [] } },
  { message: 'Explain what the last saved check covered.', expected: { references: [expect.objectContaining({ checkId: 'check-one', reviewId })] } },
])('closes the question and sends $message even if saving the skip fails', async ({ message, expected }) => {
  const text = 'Which sign-in behavior should I verify?';
  const question = { id: 'skip-question', createdAt: '2026-11-18T02:00:00Z', text, options: ['Check sign-in', 'Check sign-out'] };
  const record = { ...accepted({ id: 'skip-request', text: 'Check sign-in.', mode: 'both', permission: 'ask', references: [] }),
    state: 'completed' as const, action: 'clarify' as const, reply: text, pendingQuestionId: question.id, questions: [question] };
  let rejectSkip!: (error: Error) => void;
  let acknowledgeSend!: () => void;
  vi.mocked(api.conversationRequests).mockResolvedValue([record]);
  vi.mocked(api.skipConversationQuestion).mockImplementationOnce(() => new Promise((_, reject) => { rejectSkip = reject; }));
  vi.mocked(api.sendConversationRequest).mockImplementation((_, input) => new Promise(resolve => { acknowledgeSend = () => resolve({
    ...accepted(input), createdAt: '2026-11-18T02:01:00Z', updatedAt: '2026-11-18T02:01:00Z',
  }); }));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = await screen.findByRole('region', { name: text });
  const composer = screen.getByRole('textbox', { name: 'Message to Centinel' });
  const send = within(composer.closest('form')!).getByRole('button', { name: 'Send' });
  await user.type(composer, message);
  expect(card).toBeVisible();
  expect(api.skipConversationQuestion).not.toHaveBeenCalled();
  await user.click(send);
  await waitFor(() => expect(screen.queryByRole('region', { name: text })).not.toBeInTheDocument());
  expect(api.skipConversationQuestion).toHaveBeenLastCalledWith(project.id, record.id, question.id, record.revision);
  expect(api.sendConversationRequest).toHaveBeenCalledOnce();
  expect(api.sendConversationRequest).toHaveBeenCalledWith(project.id, expect.objectContaining({
    text: message, ...expected,
  }));
  rejectSkip(Object.assign(new Error('Not found'), { status: 404 }));
  acknowledgeSend();
  expect(api.answerConversationQuestion).not.toHaveBeenCalled();
  await waitFor(() => expect(composer).toHaveValue(''));
  expect(screen.queryByRole('heading', { name: 'Which Check do you mean?' })).not.toBeInTheDocument();
  expect(screen.queryByText(/could not skip the question/)).not.toBeInTheDocument();
  expect(await screen.findByText(message)).toBeVisible();
});

it('sends the project’s saved Check reference with a typed Check ID answer', async () => {
  const check = listChecks()[0];
  const text = 'Which saved "Order Access" check do you mean? Select it or give its Check ID.';
  const question = { id: 'check-question', createdAt: '2026-11-18T02:00:00Z', text, options: [] };
  const record = { ...accepted({ id: 'check-request', text: 'Explain a finding in Order Access.', mode: 'code', permission: 'ask', references: [] }),
    state: 'completed' as const, action: 'clarify' as const, reply: text, pendingQuestionId: question.id, questions: [question] };
  vi.mocked(api.conversationRequests).mockResolvedValue([record]);
  const answer = { kind: 'custom' as const, text: check.id, automatic: false, answeredAt: question.createdAt };
  vi.mocked(api.answerConversationQuestion).mockResolvedValue({ ...record, revision: 2, pendingQuestionId: undefined,
    questions: [{ ...question, answer }] });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(await screen.findByRole('region', { name: text }));
  await user.click(card.getByRole('radio', { name: 'Other option' }));
  await user.type(card.getByRole('textbox', { name: 'Your preference' }), check.id);
  await user.click(card.getByRole('button', { name: 'Send' }));
  expect(api.answerConversationQuestion).toHaveBeenCalledWith(project.id, record.id, expect.objectContaining({
    answer: { kind: 'custom', text: check.id }, checkReference: { checkId: check.id, reviewId, checkFocus: check.focus },
  }));
});

it.each(['question', 'chat'])('starts a focused full check when explicitly requested from %s', async source => {
  const text = 'What should the browser verify?';
  const question = { id: 'full-check-question', createdAt: '2026-11-18T02:00:00Z', text, options: [] };
  const record = { ...accepted({ id: 'full-check-request', text: 'Check the ordering flow.', mode: 'browser', permission: 'ask', references: [] }),
    state: 'completed' as const, action: 'clarify' as const, reply: text, pendingQuestionId: question.id, questions: [question] };
  vi.mocked(api.conversationRequests).mockResolvedValue([record]);
  vi.mocked(api.skipConversationQuestion).mockResolvedValue({ ...record, revision: record.revision + 1, pendingQuestionId: undefined,
    questions: [{ ...question, skippedAt: '2026-11-18T02:01:00Z' }] });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(await screen.findByRole('region', { name: text }));
  if (source === 'question') await user.click(card.getByRole('radio', { name: 'Other option' }));
  else await user.click(screen.getByRole('textbox', { name: 'Message to Centinel' }));
  await user.keyboard('Run a full check for the product catalog and cart flow{Enter}');
  await waitFor(() => expect(listChecks()).toEqual(expect.arrayContaining([expect.objectContaining({
    projectId: project.id, mode: 'both', focus: 'the product catalog and cart flow',
  })])));
  expect(api.skipConversationQuestion).toHaveBeenCalledWith(project.id, record.id, question.id, record.revision);
  expect(api.answerConversationQuestion).not.toHaveBeenCalled();
  expect(api.sendConversationRequest).not.toHaveBeenCalled();
});

it('keeps a safe response failure and its next step in the originating turn', async () => {
  const failed = { ...accepted({ id: 'validation-error', text: 'Proceed with Code only first', mode: 'code', permission: 'ask', references: [] }),
    createdAt: '2026-11-23T02:00:00Z', state: 'failed', failureStage: 'validation', error: 'Internal diagnostic text' } as const;
  vi.mocked(api.conversationRequests).mockResolvedValue([failed]);
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const heading = await screen.findByText('Centinel could not verify its response.');
  const inline = heading.closest<HTMLElement>('[role="status"]')!;
  expect(inline.closest('.pc-turn')).toHaveTextContent('Proceed with Code only first');
  expect(inline.closest('.pc-thread')).not.toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(inline).toHaveTextContent(/specific check that failed is unavailable/i);
  expect(inline).toHaveTextContent(/select Code and name the exact folder/i);
  expect(screen.queryByText('Internal diagnostic text')).toBeNull();
  const composer = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(composer, 'Review src/automation');
  expect(composer).toHaveValue('Review src/automation');
  expect(screen.queryByRole('button', { name: 'View response error' })).toBeNull();
  expect(api.sendConversationRequest).not.toHaveBeenCalled();
});

it('lists a PDF by filename and attaches it through @ for an explanation in Browser mode', async () => {
  vi.mocked(api.listArtifacts).mockResolvedValue([{ id: 'report', projectId: project.id, type: 'other', source: 'documents',
    fileName: 'report.pdf', filePath: 'uploads/report.pdf', originalPath: null, contentHash: 'fixture', createdAt: '2026-11-23T02:00:00Z' }]);
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_projectId, input) => accepted(input));
  const user = userEvent.setup();
  render(<Workspace />);
  const sources = within(await screen.findByRole('region', { name: 'Sources' }));
  expect(await sources.findByText('report.pdf')).toBeInTheDocument();
  expect(sources.getByRole('button', { name: 'Remove report.pdf' })).toBeInTheDocument();
  expect(sources.queryByRole('button', { name: 'Add documents' })).not.toBeInTheDocument();
  await returnToConversation(user);
  await user.click(screen.getByRole('button', { name: `Project sources for ${project.name}` }));
  vi.mocked(api.getArtifactContent).mockResolvedValue({ versionId: 'v1', content: btoa('%PDF-fixture'), contentHash: 'fixture', mimeType: 'application/pdf' });
  await user.click(await within(screen.getByRole('region', { name: 'Library' })).findByRole('button', { name: 'Open report.pdf' }));
  const preview = await screen.findByRole('dialog', { name: 'report.pdf' });
  expect(await within(preview).findByTitle('Preview of report.pdf')).toHaveAttribute('src', expect.stringMatching(/^data:application\/pdf;base64,/));
  expect(api.getArtifactContent).toHaveBeenCalledWith(project.id, 'report', undefined);
  expect(screen.queryByText('uploads', { exact: true })).toBeNull();
  await user.click(within(preview).getByRole('button', { name: 'Close dialog' }));
  await user.click(screen.getByRole('combobox', { name: 'Check mode' }));
  await user.click(screen.getByRole('option', { name: 'Browser' }));
  const composer = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(composer, 'Explain @report.pdf');
  await user.click(await screen.findByRole('button', { name: 'report.pdf' }));
  expect(within(screen.getByRole('list', { name: 'Draft attachments' })).getByText('PDF')).toBeInTheDocument();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(api.sendConversationRequest).toHaveBeenCalledWith(project.id,
    expect.objectContaining({ mode: 'browser', references: [expect.objectContaining({ artifactId: 'report' })] })));
});

it('offers only Code and Code and Browser in a Check mode question', async () => {
  const question = { id: 'mode-question', createdAt: '2026-11-18T02:00:00Z',
    text: 'Which Check mode should I use?', options: ['Code', 'Code and Browser'] };
  const saved = { ...accepted({ id: 'review-orders', text: 'I want to review order feature', mode: 'browser', permission: 'ask', references: [] }),
    state: 'completed' as const, action: 'clarify' as const, reply: question.text, pendingQuestionId: question.id, questions: [question] };
  vi.mocked(api.conversationRequests).mockResolvedValue([saved]);
  vi.mocked(api.answerConversationQuestion).mockResolvedValue({ ...saved, revision: saved.revision + 1,
    pendingQuestionId: undefined, state: 'awaiting_permission', action: 'code', resolvedCheckMode: 'both',
    questions: [{ ...question, answer: { kind: 'option', selectedOption: 1, text: 'Code and Browser', automatic: false, answeredAt: question.createdAt } }] });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);

  const card = within(await screen.findByRole('region', { name: question.text }));
  expect(card.getAllByRole('radio')).toHaveLength(2);
  expect(card.getByRole('radio', { name: 'Code (Recommended)' })).toBeVisible();
  await user.click(card.getByRole('radio', { name: 'Code and Browser' }));
  await user.click(card.getByRole('button', { name: 'Send' }));
  expect(api.answerConversationQuestion).toHaveBeenCalledWith(project.id, saved.id, expect.objectContaining({
    questionId: question.id, answer: { kind: 'option', selectedOption: 1 },
  }));
  expect(screen.getByRole('combobox', { name: 'Check mode' })).toHaveTextContent('Code and browser');
});

it('shows the original choice and the Review approval after continuing a saved Code answer', async () => {
  const question = 'Which verification should I run for the automation module?';
  const saved = { ...accepted({ id: 'answered-automation-question', text: 'try again', mode: 'both', permission: 'ask', references: [] }),
    createdAt: '2026-11-23T04:00:00Z', state: 'completed', action: 'clarify', selectedOption: 0, reply: question,
    questionOptions: ['Code review only', 'Code and browser'] } as const;
  const waiting = { ...saved, revision: saved.revision + 1, state: 'awaiting_permission', action: 'code', reply: 'Review Cypress files.',
    reviewContinuation: { sourceRequestId: 'saved-original', text: 'Review automation module', question } } as const;
  vi.mocked(api.conversationRequests).mockResolvedValue([{ ...saved, questionOptions: [...saved.questionOptions] }]);
  vi.mocked(api.answerConversationQuestion).mockResolvedValue({ ...waiting, questionOptions: [...waiting.questionOptions] });
  vi.mocked(api.confirmConversationRequest).mockResolvedValue({ ...waiting, questionOptions: [...waiting.questionOptions], revision: 3, state: 'running' });
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  await user.click(await screen.findByRole('button', { name: 'Continue Code Review' }));
  expect(await screen.findByText('Review Cypress files.')).toBeInTheDocument();
  expect(screen.getByText(question)).toBeInTheDocument();
  expect(screen.getByLabelText('Quoted question').closest('.pc-user-message')).toHaveTextContent('Code review only');
  expect(api.answerConversationQuestion).toHaveBeenCalledWith(project.id, saved.id, {
    revision: saved.revision, questionId: saved.id, answer: { kind: 'option', selectedOption: 0 }, askFirst: false,
  });
  await user.click(screen.getByRole('button', { name: 'Run this scope' }));
  expect(api.confirmConversationRequest).toHaveBeenCalledWith(project.id, waiting.id, waiting.revision);
});

it.each(['proceed', 'proceed with Code only first'])('switches Browser to Code and confirms the saved scope revision for %s', async approval => {
  let scope: ConversationRequest;
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_, input) => {
    scope = { ...accepted(input), state: 'awaiting_permission', action: 'code', revision: 5, reply: 'Review Cypress files.' };
    return scope;
  });
  vi.mocked(api.confirmConversationRequest).mockImplementation(async () => ({ ...scope, state: 'running', revision: 6 }));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const prompt = screen.getByRole('textbox', { name: 'Message to Centinel' });
  const mode = screen.getByRole('combobox', { name: 'Check mode' });
  expect(mode).toHaveTextContent('Browser');
  await user.click(screen.getByRole('combobox', { name: 'Project conversation permission' }));
  await user.click(screen.getByRole('option', { name: /Ask first/i }));
  await user.type(prompt, 'Conduct a code review on automation module{Enter}');
  await screen.findByRole('button', { name: 'Run this scope' });
  expect(mode).toHaveTextContent(/^Code$/);
  expect(mode).toHaveClass('ck-mode-changed');
  expect(screen.getByText('Centinel changed Check mode to Code.')).toBeInTheDocument();
  expect(api.sendConversationRequest).toHaveBeenCalledWith(project.id, expect.objectContaining({ mode: 'code', permission: 'ask' }));
  expect(api.confirmConversationRequest).not.toHaveBeenCalled();
  await user.type(prompt, `${approval}{Enter}`);
  await waitFor(() => expect(api.confirmConversationRequest).toHaveBeenCalledExactlyOnceWith(project.id, scope.id, 5));
  expect(api.sendConversationRequest).toHaveBeenCalledOnce();
  expect(api.startAutoTest).not.toHaveBeenCalled();
  expect(prompt).toHaveValue('');
});

it('keeps a waiting Browser plan untouched when the user asks to proceed with Code only', async () => {
  const waiting = { ...accepted({ id: 'browser-plan-only', text: 'Verify in Browser', mode: 'browser', permission: 'ask', references: [] }),
    createdAt: '2026-11-23T03:00:00Z', action: 'browser', state: 'awaiting_permission', reply: 'Browser scope ready.' } as const;
  vi.mocked(api.conversationRequests).mockResolvedValue([waiting]);
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  await screen.findByText('Browser scope ready.');
  const prompt = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(prompt, 'Proceed with Code only first{Enter}');
  expect(await screen.findByText(/There is no Code-only plan waiting for approval/)).toBeInTheDocument();
  expect(prompt).toHaveValue('Proceed with Code only first');
  expect(api.confirmConversationRequest).not.toHaveBeenCalled();
  expect(api.sendConversationRequest).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Run this scope' })).toBeInTheDocument();
});

it('tracks and approves a newly submitted Review by ID when history is unavailable', async () => {
  vi.mocked(api.conversationRequests).mockRejectedValue(new Error('History read failed (57014).'));
  let saved: ConversationRequest;
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_, input) => {
    saved = { ...accepted(input), state: 'awaiting_permission', action: 'code', revision: 5, reply: 'Review Cypress files.' };
    return { ...saved, state: 'accepted', revision: 1, action: undefined, reply: undefined };
  });
  vi.mocked(api.conversationRequest).mockImplementation(async () => saved);
  vi.mocked(api.confirmConversationRequest).mockImplementation(async () => ({ ...saved, state: 'running', revision: 6 }));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  await screen.findByText(/Conversation history is temporarily unavailable/);
  const prompt = screen.getByRole('textbox', { name: 'Message to Centinel' });
  await user.type(prompt, 'proceed a code review on automation module{Enter}');
  await screen.findByRole('button', { name: 'Run this scope' });
  expect(api.sendConversationRequest).toHaveBeenCalledWith(project.id, expect.objectContaining({ mode: 'code' }));
  expect(api.conversationRequest).toHaveBeenCalledWith(project.id, saved!.id);
  await user.type(prompt, 'proceed{Enter}');
  await waitFor(() => expect(api.confirmConversationRequest).toHaveBeenCalledWith(project.id, saved!.id, 5));
  expect(api.sendConversationRequest).toHaveBeenCalledOnce();
});

it('restores each draft when switching checks and posts only the sent draft to the project', async () => {
  saveCheck({ id: 'check-two', projectId: project.id, projectName: project.name, title: 'Catalog Browse', reviewId,
    createdAt: '2026-11-18T01:20:00Z', updatedAt: '2026-11-18T01:30:00Z', mode: 'code', phase: 'done', documents: [], focus: '', notes: [] });
  vi.mocked(api.sendConversationRequest).mockImplementation(async (_, input) => accepted(input));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  await user.type(screen.getByRole('textbox', { name: 'Message to Centinel' }), 'My project draft');
  await user.click(within(screen.getByRole('region', { name: 'Check Order Access' })).getByRole('button', { name: 'View' }));
  await user.click(screen.getByRole('button', { name: 'Open Order Access' }));
  const prompt = () => screen.getByRole('textbox', { name: 'Follow-up check' });
  expect(prompt()).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Remove check Order Access' })).toBeInTheDocument();
  await user.type(prompt(), 'My first check draft');
  const open = async (name: string) => {
    await user.click(screen.getByRole('button', { name: 'History' }));
    await user.click(within(screen.getByRole('dialog', { name: 'History' })).getByRole('button', { name }));
  };
  await open('Catalog Browse');
  expect(prompt()).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Remove check Order Access' })).not.toBeInTheDocument();
  await user.type(prompt(), 'abc');
  await open('Order Access');
  expect(prompt()).toHaveValue('My first check draft');
  await open('Catalog Browse');
  expect(prompt()).toHaveValue('abc');
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  const body = within(await screen.findByRole('region', { name: 'Conversation about Sample shop' }));
  expect(body.getByText('abc').closest('.pc-msg')).toHaveClass('is-me');
  expect(screen.getByRole('textbox', { name: 'Message to Centinel' })).toHaveValue('My project draft');
  expect(readConversationDraft(project.id, 'check-one').text).toBe('My first check draft');
  expect(readConversationDraft(project.id, 'check-two').text).toBe('');
});
it('uses frozen requirements and displays unavailable evidence without a fabricated zero', async () => {
  vi.mocked(api.getReviewTraceability).mockRejectedValue(new Error('snapshot unavailable'));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(screen.getByRole('region', { name: 'Check Order Access' }));
  expect(await card.findByText('Requirements unavailable')).toBeInTheDocument();
  expect(api.getReviewTraceability).toHaveBeenCalledWith(project.id, reviewId);
});

it('previews grouped Code problems with static rows in Show Detail', async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  const card = within(screen.getByRole('region', { name: 'Check Order Access' }));
  await user.click(await card.findByText('Show Detail', { selector: 'summary' }));
  const problem = await card.findByText('Order ownership check is missing');
  expect(problem).toBeVisible();
  expect(card.queryByLabelText('Problems by risk')).not.toBeInTheDocument();
  expect(card.queryByText(/^(Objective|Code scope|Browser scope)$/)).not.toBeInTheDocument();
  expect(problem.closest('summary, button, a')).toBeNull();
  expect(card.queryByRole('region', { name: 'Proven in the browser' })).not.toBeInTheDocument();
  expect(card.getByRole('button', { name: 'View' })).toBeInTheDocument();
});

it('opens coverage gaps and exports the exact browser-only card as a saved Markdown report', async () => {
  const timestamp = '2026-11-18T02:15:00Z';
  const browserId = 'browser-result';
  saveCheck({ id: 'browser-card', projectId: project.id, projectName: project.name, title: 'Catalog Filters',
    autoTestId: browserId, createdAt: timestamp, updatedAt: timestamp, mode: 'browser', phase: 'done',
    documents: [], focus: '', notes: [] });
  vi.mocked(api.autoTest).mockResolvedValue({
    schemaVersion: 1, id: browserId, projectId: project.id, ownerId: 'owner', folder: '/shop',
    createdAt: timestamp, updatedAt: timestamp, stage: 'completed', error: null, repository: null, launch: null, exploration: null,
    lanes: [], laneLimit: 1, laneNote: null, dropped: [], summary: null,
    tests: [{ id: 'test', name: 'Filter by size', goal: 'Filter products', rationale: '', requirementRef: null,
      sourceRefs: [], checks: [], startPath: '/', state: 'blocked', reason: 'Control permission was missing' }],
  });
  vi.mocked(save).mockResolvedValueOnce(null).mockResolvedValueOnce('C:/reports/catalog.md');
  vi.stubGlobal('__TAURI_IPC__', () => {});
  try {
    const user = userEvent.setup();
    render(<Workspace />);
    await returnToConversation(user);
    const card = within(screen.getByRole('region', { name: 'Check Catalog Filters' }));
    const gaps = await card.findByRole('button', { name: '1 unchecked' });
    const exportButton = await card.findByRole('button', { name: 'Export' });
    expect(card.getByText('Browser', { exact: true })).toBeInTheDocument();
    expect(card.getByText('Proven in the browser')).toBeInTheDocument();
    expect(card.queryByText('Found in code')).toBeNull();
    expect(card.getByText(new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(timestamp)))).toHaveAttribute('datetime', timestamp);
    expect(within(card.getByRole('group', { name: 'Report actions' })).getAllByRole('button').map(button => button.getAttribute('aria-label')))
      .toEqual(['Export', 'Ask about this check', 'View']);
    expect(gaps).toHaveAttribute('aria-expanded', 'false');
    await user.click(gaps);
    expect(gaps).toHaveAttribute('aria-expanded', 'true');
    expect(card.getByRole('listitem')).toHaveTextContent('Control permission was missing');
    await user.click(exportButton);
    expect(writeTextFile).not.toHaveBeenCalled();
    await user.click(exportButton);
    await waitFor(() => expect(writeTextFile).toHaveBeenCalledOnce());
    const [destination, markdown] = vi.mocked(writeTextFile).mock.calls[0];
    expect(destination).toBe('C:/reports/catalog.md');
    expect(markdown).toContain('- **Check:** Catalog Filters');
    expect(markdown).toContain('## Not checked');
    expect(markdown).toContain('| Filter by size | Could not run |');
    expect(markdown).toContain('- **Browser tests:** 0 of 1 test passed, 0 failed, 1 unclear or could not run');
    expect(markdown).not.toContain('Order ownership check is missing');
  } finally {
    vi.unstubAllGlobals();
  }
});
it('retains a newer draft typed while a previous send is awaiting acknowledgement', async () => {
  let acknowledge!: () => void;
  vi.mocked(api.sendConversationRequest).mockImplementation((_, input) => new Promise(resolve => { acknowledge = () => resolve(accepted(input)); }));
  const user = userEvent.setup();
  render(<Workspace />);
  await returnToConversation(user);
  await user.click(within(screen.getByRole('region', { name: 'Check Order Access' })).getByRole('button', { name: 'View' }));
  await user.click(screen.getByRole('button', { name: 'Open Order Access' }));
  const prompt = screen.getByRole('textbox', { name: 'Follow-up check' });
  await user.type(prompt, 'Explain this check');
  await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
  await waitFor(() => expect(api.sendConversationRequest).toHaveBeenCalledOnce());
  await user.clear(prompt);
  await user.type(prompt, 'Now explain the ownership evidence');
  acknowledge();
  const next = await screen.findByRole('textbox', { name: 'Message to Centinel' });
  expect(next).toHaveValue('');
  expect(readConversationDraft(project.id, 'check-one').text).toBe('Now explain the ownership evidence');
});

it('asks about a problem from the expanded panel and attaches it to the project message', async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  const panelElement = screen.getByRole('complementary', { name: 'What Centinel knows' });
  const panel = within(panelElement);
  expect(panelElement).toHaveClass('is-open');
  await user.click(await panel.findByText('Order ownership check is missing', { selector: 'summary .pc-ov-title' }));
  await user.click(panel.getByRole('button', { name: 'Ask about this problem' }));
  expect(await screen.findByRole('button', { name: 'Remove problem Order ownership check is missing' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Message to Centinel' })).toHaveValue('Explain the attached problem.');
  expect(screen.getByRole('complementary', { name: 'What Centinel knows' })).not.toHaveClass('is-open');
});
