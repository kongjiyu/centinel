import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { CheckData } from '../../check/useCheckData';
import { CodeWorkSection } from './CheckWorkActivity';

it('uses saved Review stages and separates working notes from recorded findings', async () => {
  const event = (name: string, detail: Record<string, unknown>) => ({ event: name, reviewId: 'review', detail, createdAt: '' });
  const data = { review: { id: 'review' }, autoTest: null, findings: [], result: { codeState: 'done' },
    live: { problems: [{ key: 'f', title: 'Missing currency label', location: 'src/cart.ts:7' }] },
    trace: { review: { progress: { completedStages: ['freezing_sources', 'indexing_context', 'deterministic_analysis'] } }, events: [
      event('review_assessment_batch_started', { batchId: 'cart', filePath: 'src/cart.ts' }),
      event('review_batch_cache_reused', { batchId: 'catalogue' }),
      event('review_analysis_batch_unverified', { batchId: 'checkout' }),
    ] } } as unknown as CheckData;
  render(<CodeWorkSection data={data} />);
  const branch = screen.getByText('Started the Code Review').closest('details');
  expect(branch).not.toHaveAttribute('open');
  await userEvent.click(screen.getByText('Started the Code Review'));
  expect(branch).toHaveAttribute('open');
  expect(branch).toContainElement(screen.getByText('I saved the exact source versions, prepared the source index, and ran the rule checks.'));
  expect(await screen.findByText('Saved the exact source versions')).toBeInTheDocument();
  expect(screen.getByText('Indexing the repo')).toBeInTheDocument();
  expect(screen.getByText('Running rule check')).toBeInTheDocument();
  expect(screen.getByText(/Referenced the previously validated batch/).tagName).toBe('P');
  expect(screen.getByText('checkout').closest('p')).toHaveTextContent('Recorded a coverage gap');
  expect(screen.getByText('Missing currency label').closest('li')).toHaveTextContent('Recorded finding Missing currency label · src/cart.ts:7');
});

it('shows active worker batches, their files, and only verified live findings while running', async () => {
  const data = { review: { id: 'review', status: 'running' }, autoTest: null,
    findings: [{ id: 'draft', title: 'Unverified draft', filePath: 'src/draft.ts' }],
    result: { codeState: 'running' },
    live: {
      batchesDone: 2, batchesTotal: 5,
      workers: [
        { worker: 1, batchId: 'b1', batchName: 'Behavior · Cart', batchNumber: 3, batchCount: 5, filePath: 'src/cart.ts' },
        { worker: 2, batchId: 'b2', batchName: 'Documents · Billing', batchNumber: 4, batchCount: 5, filePath: 'docs/billing.md' },
      ],
      problems: [{ key: 'verified', title: 'Missing currency label', location: 'src/cart.ts:7' }],
    },
    trace: { review: { progress: { completedStages: [], assessmentPhase: 'behaviors' } }, events: [] },
  } as unknown as CheckData;
  render(<CodeWorkSection data={data} />);
  await userEvent.click(screen.getByText('Started the Code Review'));

  expect(screen.queryByText('2 of 5 review batches complete')).not.toBeInTheDocument();
  const workers = screen.getByRole('list', { name: 'Active Code Review workers' });
  const workerRows = within(workers).getAllByRole('listitem');
  expect(workerRows).toHaveLength(2);
  expect(workerRows[0]).toHaveTextContent('Worker 1 is reviewing Behavior · Cart · src/cart.ts');
  expect(workerRows[1]).toHaveTextContent('Worker 2 is reviewing Documents · Billing · docs/billing.md');
  const verified = screen.getByRole('list', { name: 'Verified findings so far' });
  expect(verified).toHaveTextContent('Missing currency label · src/cart.ts:7');
  expect(verified).not.toHaveTextContent('Unverified draft');
  expect(screen.queryByText('Unverified draft')).not.toBeInTheDocument();
});

it('uses saved terminal findings instead of a stale live preview after completion', async () => {
  const data = { review: { id: 'review', status: 'completed' }, findings: [], result: { codeState: 'done' },
    evidenceLoaded: true, autoTest: null,
    live: { batchesDone: 1, batchesTotal: 1, workers: [], problems: [{ key: 'old', title: 'Retracted candidate', location: 'src/cart.ts:7' }] },
    trace: { review: { progress: { completedStages: [] } }, events: [] },
  } as unknown as CheckData;
  render(<CodeWorkSection data={data} />);
  await userEvent.click(screen.getByText('Started the Code Review'));
  expect(screen.getByRole('list', { name: 'Recorded findings' })).toBeEmptyDOMElement();
  expect(screen.queryByText('Retracted candidate')).not.toBeInTheDocument();
});
