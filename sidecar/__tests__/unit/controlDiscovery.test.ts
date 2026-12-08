import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverControls, discoveryMayRequest, discoveryTargetUrl } from '../../src/dynamic/environment/controlDiscovery.js';

const html = fs.readFileSync(path.resolve(__dirname, '../../demo/index.html'), 'utf-8');
let server: http.Server;
let origin = '';

beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/private') { response.writeHead(302, { Location: '/signin' }); response.end(); return; }
    if (request.url === '/shop') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<ul id="products"><li><span>Ceramic Mug</span><button type="button">Add to cart</button></li><li><span>Notebook</span><button type="button">Add to cart</button></li></ul>'); return; }
    if (request.url === '/broken') { response.writeHead(500, { 'Content-Type': 'text/html' }); response.end('<script>fetch("/api/fail"); throw new Error("Cannot read token eyJabc.def.ghi at /Users/me/app.js")</script>'); return; }
    if (request.url === '/warn') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<button>Go</button><script>console.error("Warning: Using UNSAFE_componentWillMount in strict mode"); setTimeout(() => { throw new Error("Boom from the app") }, 0)</script>'); return; }
    if (request.url === '/menu') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<button id="open-menu" style="display:none">Menu</button><nav><a id="about" href="/about">About</a></nav><ul id="menu"><li role="menuitem">Athletes</li><li role="menuitem">Records</li></ul><div id="tabs"><span role="tab" id="arco-tabs-3-tab-0">Individual</span></div><div id="root"><section><button>Login</button></section></div><div id=":r5:"><button>Generated</button></div>'); return; }
    if (request.url === '/remote') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<a href="/">Home</a><script>fetch("https://remote.example.com/data").then(r => r.json()); setTimeout(() => { throw new Error("Real app bug") }, 300)</script>'); return; }
    if (request.url === '/admin/create') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<header><input type="search" placeholder="Search"></header><form><label for="name_input">Tournament name</label><input id="name_input"><textarea aria-label="Venue"></textarea><input type="hidden" name="t"></form><div role="dialog"><input placeholder="Email"></div>'); return; }
    if (request.url === '/notifications') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<h2>Sign In Required</h2><p>Please sign in to see your notifications.</p>'); return; }
    if (request.url === '/api/fail') { response.writeHead(503); response.end(); return; }
    if (request.url === '/signin') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<button data-test="signin-submit">Sign In</button>'); return; }
    response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

describe('read-only control discovery', () => {
  it('proposes unique selectors with the matching action and no field values', async () => {
    const { controls } = await discoverControls(new URL(`${origin}/`));
    const bySelector = new Map(controls.map(control => [control.selector, control]));
    expect(bySelector.get('#username')).toMatchObject({ actions: ['type'], kind: 'Text field' });
    expect(bySelector.get('#password')).toMatchObject({ actions: ['type'], kind: 'Password field' });
    expect(bySelector.get('#login-btn')).toMatchObject({ actions: ['click'], label: 'Login' });
    expect(bySelector.get('#todo-input')).toMatchObject({ actions: ['type'] });
    expect(bySelector.get('#add-btn')).toMatchObject({ actions: ['click'] });
    expect(controls.length).toBeLessThanOrEqual(20);
    expect(JSON.stringify(controls)).not.toContain('password123');
  }, 30_000);

  it('recognises test-id attributes and reports pages that redirect to sign-in', async () => {
    const result = await discoverControls(new URL(`${origin}/`), { paths: ['/private'] });
    expect(result.pages[1]).toMatchObject({ redirected: true, controls: 1 });
    expect(result.pages[1].finalUrl).toMatch(/\/signin$/);
    expect(result.controls.find(control => control.selector === '[data-test="signin-submit"]')).toMatchObject({ actions: ['click'], page: '/signin' });
    await expect(discoverControls(new URL(`${origin}/`), { paths: ['https://example.com/x'] })).rejects.toThrow(/same website/);
  }, 30_000);

  it('names repeated unnamed buttons by their position and row text', async () => {
    const { controls } = await discoverControls(new URL(`${origin}/shop`));
    expect(controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: '#products > li:nth-of-type(1) > button', label: 'Add to cart — Ceramic Mug', actions: ['click'] }),
      expect.objectContaining({ selector: '#products > li:nth-of-type(2) > button', label: 'Add to cart — Notebook' }),
    ]));
  }, 30_000);

  it('shows the first real script error, never a console warning, as the page message', async () => {
    const result = await discoverControls(new URL(`${origin}/warn`), { collectHealth: true });
    expect(result.pages[0].health).toMatchObject({ pageErrors: 1, consoleErrors: 1 });
    expect(result.pages[0].health!.messages).toEqual([expect.stringContaining('Boom from the app')]);
  }, 30_000);

  it('reaches only the app and other local addresses, never remote servers', () => {
    const target = new URL('http://localhost:5173/');
    expect(discoveryMayRequest(new URL('http://localhost:5173/api'), target, 'fetch')).toBe(true);
    expect(discoveryMayRequest(new URL('http://127.0.0.1:3001/api/users'), target, 'xhr')).toBe(true);
    expect(discoveryMayRequest(new URL('http://127.0.0.1:3001/other'), target, 'document')).toBe(false);
    expect(discoveryMayRequest(new URL('https://firestore.googleapis.com/v1/x'), target, 'fetch')).toBe(false);
    expect(discoveryMayRequest(new URL('https://cdn.example.com/a.png'), target, 'image')).toBe(false);
  });

  it('marks controls that are not shown when the page loads and lists visible ones first', async () => {
    const { controls } = await discoverControls(new URL(`${origin}/menu`));
    expect(controls.map(control => control.selector)).toEqual(['#about', '#menu > li:nth-of-type(1)', '#menu > li:nth-of-type(2)', '#tabs > span', '#root > section > button', '#open-menu']);
    expect(controls.find(control => control.selector === '#menu > li:nth-of-type(1)')?.label).toMatch(/^Athletes/);
    expect(controls[0].hidden).toBeUndefined();
    expect(controls.find(control => control.selector === '#open-menu')).toMatchObject({ hidden: true, page: '/menu', pages: ['/menu'] });
  }, 30_000);

  it('keeps network errors from blocked remote requests out of script errors', async () => {
    const result = await discoverControls(new URL(`${origin}/remote`), { collectHealth: true });
    const health = result.pages[0].health!;
    expect(health.blockedRemote).toBeGreaterThanOrEqual(1);
    expect(health.blockedNetworkErrors).toBe(1);
    expect(health.pageErrors).toBe(1);
    expect(health.messages).toEqual([expect.stringContaining('Real app bug')]);
  }, 30_000);

  it('rejects non-web addresses and embedded credentials', () => {
    expect(() => discoveryTargetUrl('file:///etc/passwd')).toThrow();
    expect(() => discoveryTargetUrl('http://user:secret@example.com')).toThrow();
    expect(discoveryTargetUrl('http://localhost:37702/').origin).toBe('http://localhost:37702');
  });

  it('reads visible form fields outside dialogs and sign-in wording for the signed-out access test', async () => {
    const result = await discoverControls(new URL(`${origin}/shop`), { paths: ['/admin/create', '/notifications'], collectHealth: true });
    expect(result.pages[0].access).toEqual({ fields: 0, fieldNames: [], signInPrompt: false });
    expect(result.pages[1].access).toEqual({ fields: 2, fieldNames: ['Tournament name', 'Venue'], signInPrompt: false });
    expect(result.pages[2].access).toEqual({ fields: 0, fieldNames: [], signInPrompt: true });
    const plain = await discoverControls(new URL(`${origin}/admin/create`));
    expect(plain.pages[0].access).toBeUndefined();
  }, 30_000);

  it('records page health only when asked, without tokens or local paths', async () => {
    const plain = await discoverControls(new URL(`${origin}/`), { paths: ['/broken'] });
    expect(plain.pages[0].health).toBeUndefined();
    const result = await discoverControls(new URL(`${origin}/`), { paths: ['/broken'], collectHealth: true });
    expect(result.pages[0].health).toMatchObject({ status: 200, pageErrors: 0, serverErrors: 0 });
    const broken = result.pages[1].health!;
    expect(broken).toMatchObject({ status: 500, pageErrors: 1 });
    expect(broken.serverErrors).toBeGreaterThanOrEqual(1);
    expect(broken.messages.join(' ')).not.toMatch(/eyJabc|\/Users\/me/);
  }, 30_000);
});
