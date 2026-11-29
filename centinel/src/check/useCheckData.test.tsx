import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AutoTestSession } from '../autotest/types';
import type { CheckRecord } from './types';
import { updateCheck } from './store';
import { useCheckData } from './useCheckData';

vi.mock('../api/client', () => ({ api: { getStaticSession: () => new Promise(() => {}) } }));
vi.mock('./store', () => ({ updateCheck: vi.fn() }));

it('switches to Code while the original Review record is still loading', async () => {
  const check: CheckRecord = {
    id: 'check', projectId: 'project', projectName: 'Fixture project', reviewId: 'review', autoTestId: 'browser', createdAt: '', updatedAt: '',
    phase: 'running', mode: 'both', focus: '', documents: [], notes: [],
  };
  const browser: AutoTestSession = {
    schemaVersion: 1, id: 'browser', projectId: 'project', ownerId: 'owner', folder: '/workspace',
    createdAt: '', updatedAt: '', stage: 'failed', error: { reason: 'unsupported', message: 'This app starts with Docker.' },
    repository: null, launch: null, exploration: null, lanes: [], laneLimit: 1, laneNote: null, tests: [], dropped: [], summary: null,
  };
  renderHook(() => useCheckData(check, browser));
  await waitFor(() => expect(updateCheck).toHaveBeenCalledExactlyOnceWith('check', { mode: 'code', requestedMode: 'both' }));
});
