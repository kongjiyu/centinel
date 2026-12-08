import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportCheckSummary } from './exportCheckSummary';
import type { CheckRecord } from './types';
import type { CheckData } from './useCheckData';

const mocks = vi.hoisted(() => ({ save: vi.fn(), writeTextFile: vi.fn() }));
vi.mock('@tauri-apps/api/dialog', () => ({ save: mocks.save }));
vi.mock('@tauri-apps/api/fs', () => ({ writeTextFile: mocks.writeTextFile }));

describe('check report export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.save.mockResolvedValue('C:/tmp/check-report.md');
    mocks.writeTextFile.mockResolvedValue(undefined);
    vi.stubGlobal('__TAURI_IPC__', vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it('uses the Centinel name in the saved report filename', async () => {
    const check = { id: 'check-123', title: 'Shop check', projectName: 'Sample Shop' } as unknown as CheckRecord;
    const data = {
      requirementsState: 'unavailable',
      autoTest: null,
      result: {
        verdict: 'No problems found.', browserState: 'done', proven: [], codeState: 'done', foundInCode: [], notChecked: [], notes: [],
      },
    } as unknown as CheckData;

    await expect(exportCheckSummary(check, data)).resolves.toBe(true);

    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'centinel-check-check-123.md' }));
    expect(mocks.writeTextFile).toHaveBeenCalledOnce();
  });
});
