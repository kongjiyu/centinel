import { chromium } from 'playwright';
import { DynamicContractError } from '../types.js';
import type { InteractionAction } from '../browser/actionPolicy.js';
import type { BrowserSessionState } from './sessionVault.js';

/**
 * Read-only control discovery for environment permission authoring. It loads
 * the target page once, never clicks, types or submits, and never reads field
 * values. It only proposes unique CSS selectors that a tester then approves;
 * the recorded action policy remains the enforcement boundary.
 */
/** hidden: not rendered when the page loaded (for example a mobile menu button at desktop width, or an item in a closed menu). */
/** pages: every scanned page the control appeared on (page is the first). */
export type DiscoveredControl = { selector: string; label: string; actions: InteractionAction[]; kind: string; page?: string; pages?: string[]; hidden?: boolean };

const MAX_CONTROLS = 20;

export function discoveryTargetUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 4000) throw new DynamicContractError(400, 'Enter the test website address first.');
  let url: URL;
  try { url = new URL(value); } catch { throw new DynamicContractError(400, 'Enter a valid http or https website address.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new DynamicContractError(400, 'Enter a valid http or https website address without credentials.');
  return url;
}

/**
 * Runs inside the page: collect unique selectors and visible labels only.
 * Kept as plain JavaScript text so build tools cannot inject helpers (such as
 * esbuild's __name) that do not exist in the browser.
 */
const COLLECT_CONTROLS = String.raw`(limit) => {
  const candidates = Array.from(document.querySelectorAll('button, a[href], input, textarea, select, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [role="menuitem"]'));
  const unique = selector => { try { return document.querySelectorAll(selector).length === 1; } catch { return false; } };
  const quote = value => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const results = [];
  const seen = new Set();
  for (const element of candidates) {
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (tag === 'input' && ['hidden', 'file', 'reset'].includes(type)) continue;
    if (element.closest('a[download]')) continue;
    // Ids a UI library numbers on each render (arco-tabs-3-tab-0, rc-tabs-0-tab-1, :r5:) change between page loads,
    // so a later run cannot find them (6 Dec 2026, alpha).
    const stableId = id => id && !/^(?:[:«]r[0-9a-z]+[:»]|\d+|(?:arco|rc|ant|mui|radix|headlessui|react-aria|mantine|chakra|el|downshift|ember|ui-id)[-:_].*\d.*)$/i.test(id);
    const options = [
      stableId(element.id) ? '#' + CSS.escape(element.id) : '',
      ...['data-testid', 'data-test', 'data-cy', 'data-qa'].map(attribute => element.getAttribute(attribute) ? '[' + attribute + '="' + quote(element.getAttribute(attribute)) + '"]' : ''),
      element.getAttribute('name') ? tag + '[name="' + quote(element.getAttribute('name')) + '"]' : '',
      element.getAttribute('aria-label') ? tag + '[aria-label="' + quote(element.getAttribute('aria-label')) + '"]' : '',
    ].filter(Boolean);
    // Fallback for repeated controls without names (e.g. one "Add to cart" per row): a
    // positional path from the nearest ancestor with an id, still a plain unique CSS selector.
    const structural = () => {
      const parts = [];
      let node = element;
      for (let depth = 0; node && depth < 8; depth++) {
        if (depth > 0 && stableId(node.id)) return '#' + CSS.escape(node.id) + ' > ' + parts.join(' > ');
        const parent = node.parentElement;
        if (!parent) return '';
        const same = Array.from(parent.children).filter(child => child.tagName === node.tagName);
        parts.unshift(node.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : ''));
        node = parent;
      }
      return '';
    };
    let selector = options.find(unique);
    let positional = false;
    if (!selector) { const path = structural(); if (path && unique(path)) { selector = path; positional = true; } }
    if (!selector || seen.has(selector)) continue;
    seen.add(selector);
    const label = (element.getAttribute('aria-label')
      || (element.labels && element.labels[0] && element.labels[0].textContent)
      || element.getAttribute('placeholder')
      || (tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : element.textContent)
      || element.getAttribute('title')
      || selector).replace(/\s+/g, ' ').trim().slice(0, 80)
      + (positional && element.parentElement ? ' — ' + (element.parentElement.textContent || '').replace(element.textContent || '', '').replace(/\s+/g, ' ').trim().slice(0, 40) : '');
    const textField = tag === 'textarea' || (tag === 'input' && ['', 'text', 'email', 'password', 'search', 'number', 'tel', 'url'].includes(type));
    const toggle = (tag === 'input' && ['checkbox', 'radio'].includes(type)) || element.getAttribute('role') === 'checkbox';
    const actions = textField ? ['type'] : toggle ? ['set_checked'] : tag === 'select' ? ['select_option'] : ['click'];
    const kind = textField ? (type === 'password' ? 'Password field' : 'Text field') : toggle ? 'Checkbox' : tag === 'select' ? 'List' : tag === 'a' || element.getAttribute('role') === 'link' ? 'Link' : /^menuitem/.test(element.getAttribute('role') || '') ? 'Menu item' : 'Button';
    // Not rendered now (display: none, visibility: hidden or zero size); still listed, because a menu may reveal it.
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const hidden = style.display === 'none' || style.visibility === 'hidden' || element.getClientRects().length === 0 || (box.width === 0 && box.height === 0);
    results.push(hidden ? { selector, label, actions, kind, hidden: true } : { selector, label, actions, kind });
    if (results.filter(item => !item.hidden).length >= limit || results.length >= limit * 3) break;
  }
  // Controls a visitor can see come first, so hidden ones never crowd them out of the limit.
  return results.filter(item => !item.hidden).concat(results.filter(item => item.hidden)).slice(0, limit);
}`;

/** Smoke health of one page load (Auto test, 18 Nov 2026): counts plus at most two short, redacted messages. */
/**
 * The page scan reaches only the app itself and other local addresses (a separate local API), and opens pages only on
 * the app's own origin. Nothing is sent to remote servers, matching the Run network policy (6 Dec 2026: the scan used
 * to let remote API calls through).
 */
export function discoveryMayRequest(url: URL, target: URL, resourceType: string): boolean {
  if (url.origin === target.origin) return true;
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && resourceType !== 'document';
}

/** blockedRemote: requests to remote servers the scan did not send; blockedNetworkErrors: network-failure errors they caused, kept out of pageErrors. */
export type PageHealth = { status: number | null; pageErrors: number; consoleErrors: number; serverErrors: number; messages: string[]; blockedRemote?: number; blockedNetworkErrors?: number };

/** The message a browser or SDK gives when a request could not be sent, as happens for the requests the scan blocks. */
const NETWORK_FAILURE = /^(TypeError: )?(Failed to fetch|NetworkError when attempting to fetch resource|Load failed|Network request failed)|\(\w+\/network-request-failed\)|net::ERR_FAILED/i;
/** What a signed-out visitor saw (6 Dec 2026, user request): visible form fields outside dialogs, their names, and whether the page asks to sign in. */
export type PageAccess = { fields: number; fieldNames: string[]; signInPrompt: boolean };
export type DiscoveryPage = { url: string; finalUrl: string; controls: number; redirected: boolean; health?: PageHealth; access?: PageAccess };

/** Read-only: counts visible editable fields (not in a dialog, not search boxes) and looks for sign-in wording. */
export const READ_ACCESS = `() => {
  const visible = el => { const box = el.getBoundingClientRect(); const style = getComputedStyle(el); return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
  const fields = [...document.querySelectorAll('input, textarea, select, [contenteditable="true"]')].filter(el => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (['hidden', 'search', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'password'].includes(type)) return false;
    if (el.closest('dialog, [role="dialog"], [aria-modal="true"], header, nav, [role="search"]')) return false;
    if (/search/i.test((el.getAttribute('placeholder') || '') + (el.getAttribute('name') || '') + (el.id || ''))) return false;
    return visible(el);
  });
  const name = el => { const label = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); return ((label && label.innerText) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '').replace(/\\s+/g, ' ').trim().slice(0, 40); };
  const text = (document.body && document.body.innerText || '').slice(0, 20000);
  const password = [...document.querySelectorAll('input[type="password"]')].some(el => visible(el) && !el.closest('dialog, [role="dialog"], [aria-modal="true"]'));
  const prompt = /(sign|log)[ -]?in (is )?required|please (sign|log)[ -]?in|(sign|log)[ -]?in to (continue|view|see|access|use)|you (must|need to) (be )?(signed|logged)[ -]?in|not (authori[sz]ed|allowed)|unauthori[sz]ed|access denied|permission denied|forbidden|\\b40[13]\\b/i.test(text);
  return { fields: fields.length, fieldNames: [...new Set(fields.map(name).filter(Boolean))].slice(0, 5), signInPrompt: prompt || password };
}`;
/** Error text can carry data from the page: keep it short and withhold local paths, tokens and long numbers. */
function shortMessage(text: string): string {
  return text.replace(/(?:\/Users\/|\/home\/|\/private\/|\/tmp\/|[A-Za-z]:\\)[^\s"'<>]*/g, '[local path]')
    .replace(/\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|[A-Za-z0-9_-]{32,}|\d{9,})\b/g, '[withheld]').replace(/\s+/g, ' ').trim().slice(0, 200);
}
export type DiscoveryResult = { controls: DiscoveredControl[]; pages: DiscoveryPage[] };

/**
 * Scan the target and optional same-origin pages. A saved signed-in browser
 * session for the environment may be supplied so pages behind sign-in can be
 * read; it is used only inside this short-lived, read-only browser context.
 */
/** maxPaths/maxControls are raised only by Autonomous testing; the manual scan keeps 5 pages and 20 controls. */
export async function discoverControls(target: URL, options: { timeoutMs?: number; paths?: string[]; storageState?: BrowserSessionState; maxPaths?: number; maxControls?: number; collectHealth?: boolean } = {}): Promise<DiscoveryResult> {
  const maxPaths = Math.min(Math.max(options.maxPaths ?? 5, 0), 19);
  const maxControls = Math.min(Math.max(options.maxControls ?? MAX_CONTROLS, 1), 80);
  const pageUrls = [target, ...(options.paths ?? []).map(path => new URL(path, target))]
    .filter((url, index, all) => all.findIndex(other => other.href === url.href) === index);
  if (pageUrls.some(url => url.origin !== target.origin)) throw new DynamicContractError(400, 'Additional pages must be on the same website as the test address.');
  if (pageUrls.length > maxPaths + 1) throw new DynamicContractError(400, maxPaths === 5 ? 'Scan at most five additional pages at a time.' : `Scan at most ${maxPaths} additional pages at a time.`);
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ acceptDownloads: false, ...(options.storageState ? { storageState: options.storageState } : {}) });
    const page = await context.newPage();
    // Stay on the requested origin; the discovery never follows redirects elsewhere.
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (discoveryMayRequest(url, target, route.request().resourceType())) return route.continue();
      if (url.origin !== target.origin) health.blockedRemote = (health.blockedRemote ?? 0) + 1;
      return route.abort();
    });
    const controls: DiscoveredControl[] = [];
    const pages: DiscoveryPage[] = [];
    // Health counters for the page currently loading; read-only listeners, nothing is sent to the page.
    let health: PageHealth = { status: null, pageErrors: 0, consoleErrors: 0, serverErrors: 0, messages: [] };
    const note = (text: string) => { if (health.messages.length < 2) health.messages.push(shortMessage(text)); };
    if (options.collectHealth) {
      // A network failure after the scan blocked a remote request comes from the scan, not from the app's own code.
      page.on('pageerror', error => {
        if (health.blockedRemote && NETWORK_FAILURE.test(error.message)) { health.blockedNetworkErrors = (health.blockedNetworkErrors ?? 0) + 1; return; }
        health.pageErrors++; note(error.message);
      });
      // Console errors are counted but never shown as the message: they include framework warnings that are not
      // script errors (6 Dec 2026: a React development warning was shown as the smoke test's script error).
      page.on('console', message => { if (message.type() === 'error') health.consoleErrors++; });
      page.on('response', response => { if (response.status() >= 500 && new URL(response.url()).origin === target.origin) { health.serverErrors++; note(`${response.status()} from ${new URL(response.url()).pathname}`); } });
    }
    for (const url of pageUrls) {
      health = { status: null, pageErrors: 0, consoleErrors: 0, serverErrors: 0, messages: [] };
      try {
        const response = await page.goto(url.toString(), { waitUntil: 'networkidle', timeout: options.timeoutMs ?? 15_000 });
        health.status = response?.status() ?? null;
      } catch {
        if (url === pageUrls[0]) throw new DynamicContractError(409, 'The website could not be opened. Check that it is running and reachable, then try again.');
        pages.push({ url: url.toString(), finalUrl: page.url(), controls: 0, redirected: true, ...(options.collectHealth ? { health: { ...health, messages: ['The page did not finish loading.', ...health.messages].slice(0, 2) } } : {}) });
        continue;
      }
      const found = await page.evaluate(`(${COLLECT_CONTROLS})(${maxControls})`) as Array<{ selector: string; label: string; actions: string[]; kind: string; hidden?: boolean }>;
      const finalUrl = page.url();
      const redirected = new URL(finalUrl).pathname !== url.pathname;
      let added = 0;
      for (const item of found) {
        const existing = controls.find(control => control.selector === item.selector);
        // A control seen on any scanned page is visible.
        const at = new URL(finalUrl).pathname;
        // Every page a control was seen on, so a test can start where its controls are (6 Dec 2026, alpha).
        if (existing) { if (existing.hidden && !(item as { hidden?: boolean }).hidden) delete existing.hidden; if (!existing.pages?.includes(at) && (existing.pages?.length ?? 0) < 20) existing.pages = [...(existing.pages ?? []), at]; continue; }
        if (controls.length >= maxControls) continue;
        controls.push({ ...item, actions: item.actions as InteractionAction[], page: at, pages: [at] });
        added++;
      }
      const access = options.collectHealth ? await page.evaluate(`(${READ_ACCESS})()`).catch(() => undefined) as PageAccess | undefined : undefined;
      pages.push({ url: url.toString(), finalUrl, controls: added, redirected, ...(options.collectHealth ? { health: { ...health, messages: [...health.messages] } } : {}), ...(access ? { access } : {}) });
    }
    return { controls, pages };
  } finally {
    await browser.close().catch(() => {});
  }
}
