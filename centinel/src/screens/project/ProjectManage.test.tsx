import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/tauri';
import { api } from '../../api/client';
import type { ReviewAnalysisMap } from '../../reviewHarness';
import type { Artifact, RequirementCandidate } from '../../types';
import { RequirementsSection } from './ProjectManage';
import { compactRequirementPath } from './RequirementSourceLink';
import type { AutoTestEntry } from '../../autotest/types';

vi.mock('../../api/client', () => ({ api: {
  listRequirementCandidates: vi.fn(), extractRequirementCandidates: vi.fn(), getArtifactContent: vi.fn(),
} }));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const specification: Artifact = { id: 'spec', projectId: 'p1', source: 'repository', type: 'other', fileName: 'requirements.md',
  filePath: 'docs/requirements.md', originalPath: null, contentHash: 'current', versionId: 'v1', createdAt: '' };
const notes: Artifact = { ...specification, id: 'notes', source: 'documents', fileName: 'notes.md', filePath: 'notes.md' };
const candidate = (id: string, title: string, section: string, lineStart: number, source = specification): RequirementCandidate => ({
  id, title, statement: `The app must support ${title.toLowerCase()}.`, kind: 'requirement', projectId: 'p1',
  sourceLocator: { artifactId: source.id, filePath: source.filePath, section, lineStart }, sourceVersion: 'current', confidence: 1,
  fingerprint: id, status: 'pending_confirmation', confirmedRequirementId: null, confirmedBy: null,
  confirmedAt: null, createdAt: '', updatedAt: '',
});

it('prioritizes the specification, nests behaviors, discloses overflow, and labels saved code evidence', async () => {
  const rows = [candidate('notes', 'External export', 'Notes', 1, notes),
    candidate('round', 'Price rounding', 'REQ-1 Create Order', 4),
    { ...candidate('total', 'Order total', 'REQ-1 Create Order', 5), kind: 'acceptance_criterion' as const },
    ...Array.from({ length: 5 }, (_, i) => candidate(`other-${i}`, `Behavior ${i + 2}`, `Feature ${i + 2}`, i + 10)),
    { ...candidate('stale', 'Old requirement', 'Removed feature', 2), sourceVersion: 'older' }];
  vi.mocked(api.listRequirementCandidates).mockResolvedValue(rows);
  vi.mocked(api.extractRequirementCandidates).mockResolvedValue([]);
  const operation = (id: string, label: string): ReviewAnalysisMap['features'][number] => ({
    id, label, provisional: true, entryPoints: [{ artifactId: 'src', filePath: 'src/orders.ts', lineNumber: 12, sourceVersion: 'code' }],
    paths: [], unresolved: [], assessments: [],
  });
  const create = operation('create', 'Exported operation createOrder');
  create.assessments.push({ domain: 'business', status: 'assessed', outcome: 'pass', summary: '',
    evidence: [{ artifactId: 'spec', filePath: specification.filePath, lineNumber: 4, sourceVersion: 'current' }] });
  const analysisMap: ReviewAnalysisMap = { schemaVersion: 1, status: 'assessed', features: [create, operation('export', 'Exported operation externalExport')],
    coverage: { sourceArtifacts: 2, parsedArtifacts: 1, exhaustive: false, unresolvedEdgeCount: 0, limitations: [], unsupportedArtifacts: [] } };
  render(<RequirementsSection projectId="p1" requirements={[]} documents={[notes, specification]} analysisMap={analysisMap} onChanged={vi.fn()} />);

  const toggle = await screen.findByRole('button', { name: 'Create Order' });
  const group = toggle.closest<HTMLElement>('.pc-requirement-card')!;
  const overflow = screen.getByText('More requirement groups · 2').closest('details')!;
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(overflow).not.toHaveAttribute('open');
  expect(within(overflow).getByText('Notes')).toBeInTheDocument();
  expect(screen.queryByText('Removed feature')).not.toBeInTheDocument();
  expect(within(group).getByText('Order total')).toBeInTheDocument();
  expect(within(group).getByText('Linked implementation')).toBeInTheDocument();
  expect(within(group).getByText('src/orders.ts:12')).toBeInTheDocument();
  expect(within(screen.getByText('Possibly undocumented · 1').closest('details')!).getByText('External export', { selector: 'button span' })).toBeInTheDocument();

  fireEvent.click(toggle);
  expect(within(group).getByRole('button', { name: 'Open requirements.md · line 4' })).toBeInTheDocument();
  expect(within(group).queryByRole('button', { name: /keep|drop/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Detect Requirements' }));
  await waitFor(() => expect(api.extractRequirementCandidates).toHaveBeenNthCalledWith(2, 'p1', 'notes'));
  expect(api.extractRequirementCandidates).toHaveBeenNthCalledWith(1, 'p1', 'spec');
});

it('shortens deep paths and opens only the cited saved version without toggling the group', async () => {
  expect(compactRequirementPath('work\\branch\\docs\\uploads\\long-requirements.md')).toBe('.../branch/docs/uploads/...rements.md');
  const saved = { versionId: 'v1', contentHash: 'current', content: 'dGVzdA==', mimeType: null };
  vi.stubGlobal('__TAURI_IPC__', vi.fn());
  vi.mocked(api.listRequirementCandidates).mockResolvedValue([candidate('round', 'Price rounding', 'Checkout', 4)]);
  vi.mocked(api.getArtifactContent).mockResolvedValueOnce({ ...saved, versionId: 'newer' }).mockResolvedValueOnce(saved);
  render(<RequirementsSection projectId="p1" requirements={[]} documents={[specification]} onChanged={vi.fn()} />);
  const group = await screen.findByRole('button', { name: 'Checkout' });
  const source = screen.getByRole('button', { name: 'Open requirements.md' });
  fireEvent.click(source);
  expect(await screen.findByRole('status')).toHaveTextContent('Could not open requirements.md');
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(source);
  await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith('open_requirement_file', { extension: 'md', content: saved.content }));
  expect(api.getArtifactContent).toHaveBeenCalledWith('p1', 'spec', 'v1');
  expect(group).toHaveAttribute('aria-expanded', 'false');
});

it('refreshes detected requirements when the Code Review finishes', async () => {
  vi.mocked(api.listRequirementCandidates).mockResolvedValueOnce([])
    .mockResolvedValueOnce([candidate('auto', 'Price rounding', 'Checkout', 4)]);
  const props = { projectId: 'p1', requirements: [], documents: [specification], onChanged: vi.fn() };
  const { rerender } = render(<RequirementsSection {...props} reviewStatusKey="review:running" />);
  await waitFor(() => expect(api.listRequirementCandidates).toHaveBeenCalledWith('p1'));
  expect(screen.queryByRole('button', { name: 'Checkout' })).not.toBeInTheDocument();
  rerender(<RequirementsSection {...props} reviewStatusKey="review:pending_approval" />);
  expect(await screen.findByRole('button', { name: 'Checkout' })).toBeInTheDocument();
});

it('assigns saved Browser outcomes to the right requirement and exposes the failed assertion', async () => {
  vi.mocked(api.listRequirementCandidates).mockResolvedValue([
    candidate('round', 'Price rounding', 'REQ-1 Checkout', 4),
    { ...candidate('total', 'Order total', 'REQ-1 Checkout', 5), kind: 'acceptance_criterion' },
    candidate('receipt', 'Receipt email', 'REQ-10 Checkout', 7),
    candidate('privacy', 'Order privacy', 'REQ-2 Checkout', 8),
  ]);
  const test = (ref: string, state: AutoTestEntry['state']): AutoTestEntry => ({
    id: ref, name: 'Check checkout', goal: 'Verify checkout', rationale: '', requirementRef: ref, state, sourceRefs: [],
    startPath: '/', checks: [{ id: 'amount', criterionId: ref, description: 'Total is $9.99.', kind: 'text', required: true }],
    checkResults: [{ checkId: 'amount', criterionId: ref, verdict: 'failed', observed: 'Total is $10.00.', reason: 'wrong total', evidenceIds: [] }],
  });
  render(<RequirementsSection projectId="p1" requirements={[]} documents={[specification]}
    tests={[test('req_1', 'failed'), test('REQ-10', 'passed'), test('REQ-2', 'blocked'), test('REQ-99', 'passed')]} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Checkout' }));
  const row = (name: string) => within(screen.getByText(name).closest('li')!);
  const status = row('Price rounding').getByRole('button', { name: 'Not met' });
  fireEvent.click(status);
  expect(status).toHaveAccessibleDescription(/Expected Total is \$9\.99\. Observed Total is \$10\.00\./);
  expect(row('Order total').getByText('Not checked')).toBeVisible();
  expect(row('Receipt email').getByText('Met')).toBeVisible();
  expect(row('Order privacy').getByText('Not checked')).toBeVisible();
  expect(screen.queryByText('REQ-1')).not.toBeInTheDocument();
  expect(row('REQ-99').getByText('Met')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Requirements · 1 not met' })).toBeVisible();
});
