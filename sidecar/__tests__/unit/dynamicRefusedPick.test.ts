import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { runDynamicSession } from '../../src/dynamicRunner.js';
import { updateDynamicSessionStatus } from '../../src/dynamicSessions.js';
import { normalizeActionPolicy } from '../../src/dynamic/browser/actionPolicy.js';

const model = vi.hoisted(() => ({ analyze: vi.fn() }));
vi.mock('../../src/review/modelProvider.js', () => ({ ConfiguredModelProvider: class { analyze(request: unknown) { return model.analyze(request); } } }));
vi.mock('../../src/db.js', () => ({ getDb: async () => ({ run: vi.fn() }), saveDb: vi.fn() }));
vi.mock('../../src/dynamicSessions.js', () => ({ updateDynamicSessionStatus: vi.fn(), addEvidence: vi.fn() }));
vi.mock('../../src/tokenUsage.js', () => ({ recordTokenUsage: vi.fn() }));

// A model that names the wrong control (DEF-12: the "Remember me" checkbox instead of Sign In) is refused
// without pressing anything and may choose again, at most twice per run.
const page = `<!doctype html><title>Sign in</title><h1>Sign in</h1>
<label><input type="checkbox" id="remember"> Remember me</label>
<button id="signin" onclick="document.querySelector('h1').textContent='Welcome'">Sign In</button>`;
let server: http.Server; let origin: string;
beforeAll(async () => {
  server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

const reply = (result: object) => ({ result: { reasoning: 'r', ...result }, usage: { inputTokens: 1, outputTokens: 1 } });
const wrong = reply({ action: 'click', selector: '#remember', targetDescription: 'Sign In button' });
const right = reply({ action: 'click', selector: '#signin', targetDescription: 'Sign In button' });
const done = reply({ action: 'finish_success', summary: 'Signed in' });

async function run(answers: object[]) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'centinel-refused-pick-'));
  vi.mocked(updateDynamicSessionStatus).mockClear();
  model.analyze.mockReset();
  for (const answer of answers) model.analyze.mockResolvedValueOnce(answer);
  model.analyze.mockResolvedValue(done);
  const session = { id: `refused-${answers.length}`, projectId: 'project-1', type: 'dynamic' as const, name: 'Refused', status: 'queued' as const, targetUrl: origin + '/', goal: 'Sign in', missionType: 'smoke' as const, browserMode: 'headed' as const, maxSteps: 6, finalSummary: '', failureReason: '', createdAt: '', updatedAt: '' };
  try {
    await runDynamicSession(session, workspace, {
      vision: { ownerId: 'u', provider: 'codex', apiFormat: 'codex-app-server', model: 'm', apiKey: '', baseUrl: '' } as any,
      observationMode: 'dom_first', viewport: { width: 1024, height: 640 },
      actionPolicy: normalizeActionPolicy({ schemaVersion: 1, interactions: [{ selector: '#signin', actions: ['click'] }], allowCoordinates: false }),
      live: { laneId: 'lane-1', headless: true, sink: { frame: () => {}, action: () => {} } },
    } as any);
    const statuses = vi.mocked(updateDynamicSessionStatus).mock.calls.map(call => call.slice(1).join(' | ')).join('\n');
    const trace = fs.readdirSync(workspace, { recursive: true }).map(String).find(file => file.endsWith('action-trace.json'));
    const rows = trace ? JSON.parse(fs.readFileSync(path.join(workspace, trace), 'utf8')) : [];
    return { statuses, rows: (Array.isArray(rows) ? rows : rows.entries) as Array<{ result: string; selector?: string }>, prompts: model.analyze.mock.calls.map(call => JSON.stringify(call[0])) };
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}

describe('a refused pick of an unapproved control', () => {
  it('presses nothing, tells the model, and lets it choose the approved control', async () => {
    const { statuses, rows, prompts } = await run([wrong, right]);
    expect(rows.map(row => row.result)).toEqual(['refused', 'success', 'success']); // the last row is finish_success
    expect(prompts[1]).toContain('Refused, nothing was pressed');
    expect(statuses).not.toContain('not approved');
    expect(statuses).toContain('success');
  }, 30000);

  it('names the control the refused reference points at', async () => {
    const byRef = reply({ action: 'click', elementRef: 'e0', targetDescription: 'Sign In button' });
    const { rows, prompts } = await run([byRef, right]);
    expect(rows[0].result).toBe('refused');
    expect(prompts[1]).toMatch(/e0 is the checkbox Remember me, not the control you described/);
  }, 30000);

  it('stops at once when the same refused control is proposed again', async () => {
    const { statuses, rows } = await run([wrong, wrong]);
    expect(rows.map(row => row.result)).toEqual(['refused', 'blocked']);
    expect(statuses).toContain('blocked');
  }, 30000);

  it('still stops the run after a third refused pick', async () => {
    const other = reply({ action: 'click', elementRef: 'e0', targetDescription: 'Sign In button' });
    const third = reply({ action: 'click', selector: 'label', targetDescription: 'Sign In button' });
    const { statuses, rows } = await run([wrong, other, third]);
    expect(rows.map(row => row.result)).toEqual(['refused', 'refused', 'blocked']);
    expect(statuses).toContain('blocked');
  }, 30000);
});
