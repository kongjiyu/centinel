import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { runDynamicSession, settlePage } from '../../src/dynamicRunner.js';
import { updateDynamicSessionStatus } from '../../src/dynamicSessions.js';

const model = vi.hoisted(() => ({ analyze: vi.fn() }));
vi.mock('../../src/review/modelProvider.js', () => ({ ConfiguredModelProvider: class { analyze(request: unknown) { return model.analyze(request); } } }));
vi.mock('../../src/db.js', () => ({ getDb: async () => ({ run: vi.fn() }), saveDb: vi.fn() }));
vi.mock('../../src/dynamicSessions.js', () => ({ updateDynamicSessionStatus: vi.fn(), addEvidence: vi.fn() }));
vi.mock('../../src/tokenUsage.js', () => ({ recordTokenUsage: vi.fn() }));

// Pages that ask for a resource on another origin after a click, like RWA's remote avatar images (DEF-10).
const pages: Record<string, string> = {
  '/image': `<!doctype html><title>Image</title><h1>Avatar</h1><button id="go" onclick="const i=new Image();i.src='http://remote.invalid/avatar.png';document.body.append(i);document.querySelector('h1').textContent='Shown'">Go</button>`,
  '/script': `<!doctype html><title>Script</title><h1>Script</h1><button id="go" onclick="const s=document.createElement('script');s.src='http://remote.invalid/app.js';document.body.append(s);">Go</button>`,
};
let server: http.Server; let origin: string;
beforeAll(async () => {
  server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(pages[req.url ?? ''] ?? pages['/image']); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

async function run(pathName: string) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'centinel-remote-resources-'));
  vi.mocked(updateDynamicSessionStatus).mockClear();
  model.analyze.mockReset()
    .mockResolvedValueOnce({ result: { action: 'click', selector: '#go', targetDescription: 'Go button', reasoning: 'Open' }, usage: { inputTokens: 1, outputTokens: 1 } })
    .mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 300)); return { result: { action: 'finish_success', summary: 'Done', reasoning: 'Done' }, usage: { inputTokens: 1, outputTokens: 1 } }; });
  const session = { id: `remote-${pathName.slice(1)}`, projectId: 'project-1', type: 'dynamic' as const, name: 'Remote', status: 'queued' as const, targetUrl: origin + pathName, goal: 'Click go', missionType: 'smoke' as const, browserMode: 'headed' as const, maxSteps: 3, finalSummary: '', failureReason: '', createdAt: '', updatedAt: '' };
  try {
    await runDynamicSession(session, workspace, {
      vision: { ownerId: 'u', provider: 'codex', apiFormat: 'codex-app-server', model: 'm', apiKey: '', baseUrl: '' } as any,
      observationMode: 'dom_first', viewport: { width: 1024, height: 640 }, live: { laneId: 'lane-1', headless: true, sink: { frame: () => {}, action: () => {} } },
    });
    return vi.mocked(updateDynamicSessionStatus).mock.calls.map(call => call.slice(1).join(' | ')).join('\n');
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}

describe('remote resources outside the allowed origins', () => {
  it('skips a remote image without stopping the run', async () => {
    const statuses = await run('/image');
    expect(statuses).not.toContain('blocked outside the allowed origins');
    expect(statuses).toContain('success');
  }, 30000);
  it('still stops the run for a remote script', async () => {
    const statuses = await run('/script');
    expect(statuses).toContain('blocked outside the allowed origins (http://remote.invalid');
  }, 30000);
});

describe('settling the page before a step', () => {
  it('waits for load and then network quiet within the time limit, and never fails the step', async () => {
    const states: string[] = [];
    await settlePage({ waitForLoadState: async state => { states.push(state); if (state === 'networkidle') throw new Error('timeout'); } });
    expect(states).toEqual(['load', 'networkidle']);
    const aborted = new AbortController(); aborted.abort();
    states.length = 0;
    await settlePage({ waitForLoadState: async state => { states.push(state); } }, aborted.signal);
    expect(states).toEqual([]);
  });
});
