import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { pageShowsNothing } from '../../src/dynamic/emptyPage.js';

// Alpha finding A-8 (6 Dec 2026): a page that rendered nothing must never let a test pass.
describe('empty page guard', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it.each([
    ['an app root that never rendered', '<div id="root"></div><script>throw new Error("Firebase: Error (auth/invalid-api-key)")</script>', true],
    ['only whitespace and a hidden input', '<main>  </main><input type="hidden" value="x">', true],
    ['visible text', '<h1>Tournaments</h1>', false],
    ['a control without text', '<button aria-label="Menu"></button>', false],
    ['a link', '<a href="/records"></a>', false],
  ])('%s', async (_name, html, empty) => {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      expect(await pageShowsNothing(page)).toBe(empty);
    } finally { await page.close(); }
  });
});

describe('verified Run on an empty page (alpha A-8)', () => {
  it('saves a body-only check as uncertain, never passed, with the empty-page reason', async () => {
    const { DynamicService } = await import('../../src/dynamic/service.js');
    const { InMemoryDynamicRepository } = await import('../../src/dynamic/inMemoryRepository.js');
    const { verifyAndRetain } = await import('../../src/dynamic/runnerBridge.js');
    const { EMPTY_PAGE_REASON } = await import('../../src/dynamic/emptyPage.js');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const browser = await chromium.launch();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'centinel-empty-page-'));
    try {
      const service = new DynamicService(new InMemoryDynamicRepository());
      const rev = await service.saveMission('project', 'actor', { name: 'Usability', goal: 'Observe the page', targetUrl: 'http://localhost:3000/', maxSteps: 3, context: null, contextAcknowledged: false,
        checks: [{ id: 'body', criterionId: 'one', description: 'The page is visible', kind: 'element_visible' as const, selector: 'body', required: true }] });
      for (const [html, verdict] of [['<div id="root"></div>', 'uncertain'], ['<h1>Tournaments</h1>', 'passed']] as const) {
        const page = await browser.newPage();
        try {
          await page.setContent(html);
          const { run } = await service.start('project', 'actor', rev.id, `run-${verdict}`);
          await service.claim('project', run.id);
          const result = await verifyAndRetain(service, run, page, path.join(root, verdict));
          expect(result.verdict).toBe(verdict);
          if (verdict === 'uncertain') expect(result.checks?.[0]).toMatchObject({ verdict: 'uncertain', reason: EMPTY_PAGE_REASON });
        } finally { await page.close(); }
      }
    } finally { await browser.close(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('remote requests in a Run (6 Dec 2026)', () => {
  it('skips remote API calls without stopping the run, but still stops on remote pages, scripts and sockets', async () => {
    const { PASSIVE_RESOURCE_TYPES } = await import('../../src/dynamicRunner.js');
    for (const type of ['fetch', 'xhr', 'ping', 'eventsource', 'image', 'font', 'media', 'stylesheet']) expect(PASSIVE_RESOURCE_TYPES.has(type)).toBe(true);
    for (const type of ['document', 'script', 'websocket', 'other']) expect(PASSIVE_RESOURCE_TYPES.has(type)).toBe(false);
  });
});
