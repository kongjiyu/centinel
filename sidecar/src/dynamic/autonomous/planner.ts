import crypto from 'node:crypto';
import type { InteractionAction } from '../browser/actionPolicy.js';
import type { DiscoveryResult } from '../environment/controlDiscovery.js';
import { validateMission } from '../service.js';
import type { CheckDefinition, MissionInput } from '../types.js';
import type { RepoDigest } from './repoDigest.js';

/**
 * Turns a repository digest plus the controls Centinel actually saw in the running app
 * into validated browser tests. The model proposes; every test is checked here before use.
 * Verdicts later come only from independent checks, never from this plan.
 */
export const MAX_AUTO_TESTS = 10;
export const AUTO_TEST_MAX_STEPS = 25;
const MAX_CONTROLS_PER_TEST = 20;
const MAX_CHECKS_PER_TEST = 5;
const PLAN_CHECK_KINDS = ['url', 'visible_text', 'element_visible', 'field_value'] as const;

/** repeatable: the steps use this control more than once (e.g. Add to cart twice); otherwise each approved control acts once. */
export type AutoTestControl = { selector: string; actions: InteractionAction[]; repeatable?: boolean };
export type AutoTest = {
  id: string;
  name: string;
  goal: string;
  rationale: string;
  startPath: string;
  requirementRef: string | null;
  sourceRefs: Array<{ path: string; line: number }>;
  controls: AutoTestControl[];
  mission: MissionInput;
};
export type DroppedTest = { name: string; reason: string };
/** A saved test definition that can be run again without planning (project conversation, 13 Nov 2026). */
export type AutoTestPreset = {
  name: string; goal: string; startPath: string; requirementRef: string | null;
  sourceRefs: Array<{ path: string; line: number }>; checks: CheckDefinition[]; controls: AutoTestControl[];
};
/** A request typed in the project conversation. History holds earlier requests so test data given before is reused. */
export type AutoTestRequest = { text: string; base: AutoTestPreset | null; history: string[] };
export const MAX_REQUEST_TESTS = 3;
export const MAX_REQUEST_CHARS = 2000;
export type AutoTestPlan = { tests: AutoTest[]; dropped: DroppedTest[] };

/** Strict structured-output schema (every property required; nullable where optional). */
export const AUTO_TEST_PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['reply', 'tests'],
  properties: {
    reply: { type: 'string' },
    tests: {
      type: 'array', maxItems: MAX_AUTO_TESTS,
      items: {
        type: 'object', additionalProperties: false,
        required: ['name', 'goal', 'rationale', 'startPath', 'requirementRef', 'sourceRefs', 'controls', 'checks'],
        properties: {
          name: { type: 'string' },
          goal: { type: 'string' },
          rationale: { type: 'string' },
          startPath: { type: 'string' },
          requirementRef: { type: ['string', 'null'] },
          sourceRefs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['path', 'line'], properties: { path: { type: 'string' }, line: { type: 'integer' } } } },
          controls: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['selector', 'actions', 'repeatable'], properties: { selector: { type: 'string' }, actions: { type: 'array', items: { type: 'string', enum: ['click', 'type', 'select_option', 'set_checked'] } }, repeatable: { type: 'boolean' } } } },
          checks: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['kind', 'description', 'expected', 'selector'],
              properties: {
                kind: { type: 'string', enum: [...PLAN_CHECK_KINDS] },
                description: { type: 'string' },
                expected: { type: ['string', 'null'] },
                selector: { type: ['string', 'null'] },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const AUTO_TEST_SYSTEM_PROMPT = 'You are a senior QA engineer planning end-to-end browser tests for a web app you have only read, not run. Return JSON only.';

/** Selectors a test may act on: what the scan saw, plus form fields declared in source. */
export function knownSelectors(digest: Pick<RepoDigest, 'forms'>, discovery: DiscoveryResult): Map<string, Set<InteractionAction>> {
  const known = new Map<string, Set<InteractionAction>>();
  const add = (selector: string, actions: InteractionAction[]) => {
    const set = known.get(selector) ?? new Set<InteractionAction>();
    actions.forEach(action => set.add(action));
    known.set(selector, set);
  };
  for (const control of discovery.controls) add(control.selector, control.actions);
  for (const form of digest.forms) {
    for (const field of form.fields) {
      const selector = field.id ? `#${field.id}` : field.name ? `[name="${field.name}"]` : null;
      if (!selector || !/^[#[][\w\-="[\] .:]+$/.test(selector)) continue;
      if (field.tag === 'button' || field.type === 'submit' || field.type === 'button') add(selector, ['click']);
      else if (field.tag === 'select') add(selector, ['select_option', 'click']);
      else if (field.type === 'checkbox' || field.type === 'radio') add(selector, ['set_checked', 'click']);
      else add(selector, ['type', 'click']);
    }
    if (form.id) add(`#${form.id} button[type="submit"]`, ['click']);
    if (form.id) add(`#${form.id} button`, ['click']);
  }
  return known;
}

function describePreset(preset: AutoTestPreset): string {
  return [`Name: ${preset.name}`, `Start page: ${preset.startPath}`, `Steps: ${preset.goal}`,
    `Checks:\n${preset.checks.map(check => `- ${check.kind}${'selector' in check && check.selector ? ` ${check.selector}` : ''}${'expected' in check && check.expected ? ` = ${check.expected}` : ''} (${check.description})`).join('\n')}`,
    `Controls: ${preset.controls.map(control => `${control.selector} (${control.actions.join(', ')})`).join('; ') || 'none'}`].join('\n');
}

export function buildPlanPrompt(input: { appUrl: string; digest: RepoDigest; discovery: DiscoveryResult; maxTests?: number; request?: AutoTestRequest | null; focus?: string | null }): string {
  const { digest, discovery, request } = input;
  const selectors = knownSelectors(digest, discovery);
  const labels = new Map(discovery.controls.map(control => [control.selector, control.label]));
  const seenOn = new Map(discovery.controls.map(control => [control.selector, control.pages ?? (control.page ? [control.page] : [])]));
  const where = (selector: string) => { const pages = seenOn.get(selector) ?? []; return pages.length ? ` (on ${pages.slice(0, 3).join(', ')}${pages.length > 3 ? ` and ${pages.length - 3} more` : ''})` : ''; };
  const hiddenSelectors = new Set(discovery.controls.filter(control => control.hidden).map(control => control.selector));
  const intro = request ? [
    `A person working on this app wrote, in their own words: \"\"\"${request.text}\"\"\"`,
    request.base
      ? `They are talking about this existing test. Return ONE complete revised test that keeps what they did not ask to change:\n${describePreset(request.base)}`
      : `Write up to ${MAX_REQUEST_TESTS} browser tests (usually one) for the running app at ${input.appUrl} that verify exactly what they asked. Do not add unrelated tests.`,
    request.history.length ? `Earlier messages in this project (they may contain test accounts or values to reuse):\n${request.history.map(text => `- ${text}`).join('\n')}` : '',
    'reply: one or two plain sentences to the person. If the message is a question or cannot be tested through the browser, explain that in reply and return no tests. Never claim a test passed or failed; Centinel decides that from its own checks.',
    'Accounts, codes and values the person typed may be used as test data; they are test accounts for this local app.',
  ].filter(Boolean) : [
    `Plan up to ${input.maxTests ?? MAX_AUTO_TESTS} independent browser tests for the running app at ${input.appUrl}.`,
    'Cover the most important user journeys and every stated requirement you can test through the UI. Prefer requirements that state exact messages or rules.',
    input.focus ? `The person asked this check to focus on, in their own words: \"\"\"${input.focus}\"\"\" Give those journeys priority, then use any remaining tests for other important journeys.` : '',
    'reply: an empty string.',
  ].filter(Boolean);
  const sections = [
    ...intro,
    'Rules:',
    '- Each test starts from startPath (a path on the app, e.g. "/") with fresh app state; tests never depend on each other.',
    `- goal: plain step-by-step instructions a browser agent can follow, including exact text to type, one step per line. Use only accounts, codes and values written in the repository (seed files, README, fixtures)${request ? ', given by the person' : ''} or invented harmless values. Never invent real-looking secrets.`,
    '- controls: every selector the agent must click or type into, chosen ONLY from "Allowed controls" below, with the actions needed. repeatable: true only when the steps use that same control more than once (for example clicking Add to cart twice); otherwise false.',
    '- checks: 1-5 observable outcomes after the journey, written from the requirement (what SHOULD happen), not from guesses about bugs. kinds: visible_text (expected = exact text that must appear), url (expected = path or full URL), element_visible (selector), field_value (selector + expected). selector must come from Allowed controls when used. Every test needs at least one check of what the page shows (visible_text, element_visible or field_value); a url check only proves which page is open, and the start page alone proves nothing. A check that already holds when the start page opens (a control visible from the start) also proves nothing: check what the steps change, such as new text, a new address or the value in a field.',
    '- requirementRef: the requirement id (e.g. "REQ-1") the test verifies, or null. sourceRefs: files/lines from the digest that implement the journey.',
    '- Do not assume the app is correct or broken; write the expected behaviour.',
    // 19 Nov 2026: a test once expected "Sign in to view orders." from an API route the page never calls.
    '- Checks are evaluated only on the final page after the last step. Never write a test that compares two moments (for example the error after a wrong email with the error after a wrong password); write one test per outcome instead.',
    '- Check only what is on the page after the last step. Controls and forms used earlier in the journey may be gone by then (for example a sign-in form after signing in).',
    '- Every expected text must be something the page itself shows during the journey you describe, reached only through the allowed controls. Do not expect error messages from server routes the page never calls, and do not test pages or routes that no allowed control leads to.',
    '- Say exactly how many times to press each control (for example "click Add to cart for Ceramic Mug twice"), and make checks match those counts.',
    '- Each expected text is the text of one place on the page, for example "Ceramic Mug" or "$12.50". Never join text from separate parts of the page into one expected text (not "Ceramic Mug$12.50"); write two checks instead.',
    '- Sign in only with accounts found in the project\'s seed, fixture data or demo documentation (for example data/*seed*.json or the README). Never take usernames or passwords from test files (*.test.*, *.spec.*, *.cy.*, cypress/, __tests__/), because those accounts may not exist in the running app.',
    // 9 Dec 2026: every Sample Shop sign-in goal said "enter the demo account credentials" without the values, so
    // the browser agent, which never sees the repository, typed made-up ones.
    '- The browser agent never sees the repository, so write every value it must type in double quotes in the goal, for example: Type "shopper@example.com" into the Email field. Type "shopper-password" into the Password field. To sign in with an existing account, copy its exact email or username and password from the README, seed or fixture data. A goal such as "sign in as the demo user" or "enter the demo credentials" without those quoted values cannot be followed.',
    `- A test has at most ${AUTO_TEST_MAX_STEPS} browser steps, and each click, typing or finishing counts as one. Keep every test well inside that, using the fewest presses that show the behaviour.`,
    '',
    `Allowed controls (selector: actions — visible label (pages it was seen on: start the test on one of them); "[hidden]" means not shown when the page loads, for example a mobile-only button or an item in a closed menu: use it only after a step that opens it, and never expect it to be visible otherwise):\n${[...selectors].map(([selector, actions]) => `${selector}: ${[...actions].join(', ')}${labels.get(selector) ? ` — ${labels.get(selector)}` : ''}${where(selector)}${hiddenSelectors.has(selector) ? ' [hidden]' : ''}`).join('\n') || '(none found)'}`,
    `Pages scanned:\n${discovery.pages.map(page => `${new URL(page.finalUrl).pathname} (${page.controls} controls${page.redirected ? ', redirected' : ''})`).join('\n')}`,
    `Detected routes:\n${digest.routes.slice(0, 80).map(route => `${route.method ?? ''} ${route.path} [${route.kind}] ${route.file}:${route.line}`.trim()).join('\n') || '(none)'}`,
    digest.requirementsText ? `Requirements:\n${digest.requirementsText}` : 'Requirements: none written; infer expected behaviour from the README and code.',
    `Repository excerpts:\n${digest.entries.map(entry => `--- ${entry.path}:${entry.startLine}-${entry.endLine} (${entry.kind})\n${entry.text}`).join('\n')}`,
  ];
  return sections.join('\n\n');
}

const SECRET_LIKE = /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const QUOTED_VALUES = /["“`][^"”`\n]+["”`]|(?:^|\s)'[^'\n]+'/g;
const SIGN_IN_WORDING = /\b(?:sign(?:s|ed|ing)?[ -]?in|log(?:s|ged|ging)?[ -]?in)\b/i;
const EXISTING_ACCOUNT = /\b(?:sign(?:s|ed)?[ -]?in|log(?:s|ged)?[ -]?in) as\b|\b(?:demo|seeded|existing|registered|valid|correct)\b[^.\n]{0,30}\b(?:account|user|shopper|customer|admin|email|username|credentials|password)\b|\bcredentials\b/i;
/** A goal that signs in with an account that already exists (not a made-up wrong one). */
export const namesExistingAccountSignIn = (goal: string) => SIGN_IN_WORDING.test(goal) && EXISTING_ACCOUNT.test(goal);
const clean = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * An expected address must be a page the app has: a page route found in the repository, a server GET route, or a
 * page the scan opened (6 Dec 2026, alpha: the AI expected /login on an app whose sign-in is a dialog, so the test
 * could never pass). With fewer than two known pages the routes were not found, and every address is accepted.
 */
function pageMatcher(digest: RepoDigest, discovery: DiscoveryResult): (url: string) => boolean {
  const paths = [
    ...digest.routes.filter(route => route.kind === 'page' || (route.kind === 'server' && (!route.method || route.method === 'GET'))).map(route => route.path),
    ...discovery.pages.flatMap(page => [page.url, page.finalUrl]).map(value => { try { return new URL(value).pathname; } catch { return ''; } }).filter(Boolean),
  ];
  const trim = (value: string) => value.replace(/\.html?$/i, '').replace(/\/+$/, '') || '/';
  const patterns = [...new Set(paths.map(trim))].map(path => new RegExp(`^${path.split('/').map(part => part === '*' ? '.*' : part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/')}$`));
  if (patterns.length < 2) return () => true;
  return url => { try { const path = trim(new URL(url).pathname); return patterns.some(pattern => pattern.test(path)); } catch { return false; } };
}

function resolvePath(appUrl: string, value: string): string | null {
  try {
    const url = new URL(value || '/', appUrl);
    return url.origin === new URL(appUrl).origin ? url.href : null;
  } catch {
    return null;
  }
}

/** Reasons a second answer cannot fix: limits, duplicates and secret-looking values. */
const UNREVISABLE = /^(More tests than the limit|Duplicate test name|Contained a value that looks like a real secret)/;
/** Dropped tests that one revision request may correct (9 Dec 2026). */
export const revisableDrops = (dropped: DroppedTest[]) => dropped.filter(item => !UNREVISABLE.test(item.reason)).slice(0, MAX_AUTO_TESTS);
/**
 * One follow-up request for tests validation dropped (9 Dec 2026: six of ten Sample Shop tests were dropped for
 * checks that already held at the start). The answer is validated exactly like the first; nothing is repaired here.
 */
export function buildRevisionPrompt(basePrompt: string, dropped: DroppedTest[], kept: string[]): string {
  return [
    basePrompt,
    'Your previous answer was checked. These tests were not accepted, for the reason given:',
    dropped.map(item => `- ${JSON.stringify(item.name)}: ${item.reason}`).join('\n'),
    kept.length ? `These tests were accepted; do not repeat them: ${kept.map(name => JSON.stringify(name)).join(', ')}.` : '',
    'Return in "tests" a corrected version of each test above that can be fixed, following every rule, and leave out any that cannot. reply: an empty string.',
  ].filter(Boolean).join('\n\n');
}

/** Validate the model's plan. Unsafe or unusable tests are dropped with a reason, never repaired by guessing. */
export function validatePlan(raw: unknown, input: { appUrl: string; projectId: string; digest: RepoDigest; discovery: DiscoveryResult; maxTests?: number }): AutoTestPlan {
  const limit = input.maxTests ?? MAX_AUTO_TESTS;
  const dropped: DroppedTest[] = [];
  const tests: AutoTest[] = [];
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { tests?: unknown }).tests) ? (raw as { tests: unknown[] }).tests : [];
  const selectors = knownSelectors(input.digest, input.discovery);
  const knownPage = pageMatcher(input.digest, input.discovery);
  const controlPages = new Map(input.discovery.controls.map(control => [control.selector, control.pages ?? (control.page ? [control.page] : [])]));
  const labelCounts = new Map<string, string[]>();
  for (const control of input.discovery.controls) {
    const label = control.label?.trim().toLowerCase();
    if (!label || label.length < 3 || label.length > 40 || !selectors.has(control.selector)) continue;
    const list = labelCounts.get(label) ?? [];
    if (!list.includes(control.selector)) list.push(control.selector);
    labelCounts.set(label, list);
  }
  const uniqueLabels = new Map([...labelCounts].filter(([, list]) => list.length === 1).map(([label, list]) => [label, list[0]]));
  const digestPaths = new Set([...input.digest.entries.map(entry => entry.path), ...input.digest.routes.map(route => route.file), ...input.digest.forms.map(form => form.file)]);
  const names = new Set<string>();
  for (const item of list.slice(0, MAX_AUTO_TESTS * 2)) {
    const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = clean(row.name, 120) || 'Untitled test';
    const drop = (reason: string) => { dropped.push({ name, reason }); };
    if (tests.length >= limit) { drop('More tests than the limit.'); continue; }
    if (names.has(name.toLowerCase())) { drop('Duplicate test name.'); continue; }
    const goal = clean(row.goal, 2000);
    if (!goal) { drop('No instructions.'); continue; }
    if (SECRET_LIKE.test(JSON.stringify(row))) { drop('Contained a value that looks like a real secret.'); continue; }
    // Checks see only the final page, so a comparison between two moments cannot be checked (30 Nov 2026, DEF-18).
    if (/\bcompare\b[^.]*\b(step|previous|earlier|first|before)\b/i.test(goal)) { drop('Compares two moments, but checks see only the final page; write one test per outcome.'); continue; }
    // ...and so can one that confirms an outcome, then repeats the journey for a second one (9 Dec 2026: "Confirm the
    // error appears. Reload the page. Type ... Click Sign in again. Confirm ..." stopped on the second Sign in).
    if (/\b(confirm|verify|check)\b[^.\n]*[.\n][\s\S]*\b(again|a second time)\b[\s\S]*\b(confirm|verify|check)\b/i.test(goal)) { drop('Checks two outcomes in one journey, but checks see only the final page; write one test per outcome.'); continue; }
    // The browser agent sees only the goal, so signing in with an existing account needs the exact values: at least
    // two quoted ones, the account and its password (9 Dec 2026).
    if (namesExistingAccountSignIn(goal) && (goal.match(QUOTED_VALUES)?.length ?? 0) < 2) { drop('It signs in with an existing account but does not say the exact account details to type.'); continue; }
    let target = resolvePath(input.appUrl, clean(row.startPath, 500));
    if (!target) { drop('Start page is not on the app.'); continue; }

    const controls: AutoTestControl[] = [];
    let unknownControl = false;
    for (const control of Array.isArray(row.controls) ? row.controls : []) {
      const selector = clean((control as { selector?: unknown })?.selector, 500);
      const allowed = selectors.get(selector);
      if (!allowed) { unknownControl = true; continue; }
      const wanted = Array.isArray((control as { actions?: unknown }).actions) ? (control as { actions: unknown[] }).actions : [];
      const actions = [...new Set(wanted.filter((action): action is InteractionAction => typeof action === 'string' && allowed.has(action as InteractionAction)))];
      if (!actions.length || actions.length !== wanted.length || controls.some(existing => existing.selector === selector)) { unknownControl = true; continue; }
      // The action policy allows repeatable only on clickable grants.
      controls.push({ selector, actions, ...((control as { repeatable?: unknown }).repeatable === true && actions.includes('click') ? { repeatable: true } : {}) });
    }
    if (unknownControl) { drop('A required control or action was unavailable or duplicated.'); continue; }
    // A discovered control that the test's own steps name by selector (or as id "x") is added when the plan
    // left it out (30 Nov 2026, DEF-12: a sign-up test typed into #username without listing it).
    for (const [selector, actions] of selectors) {
      if (controls.some(existing => existing.selector === selector)) continue;
      const id = /^#([A-Za-z][\w-]*)$/.exec(selector)?.[1];
      const named = /[#[]/.test(selector) && goal.includes(selector) || (!!id && new RegExp(`\\bid\\s*=?\\s*["']${id}["']`).test(goal));
      if (named) controls.push({ selector, actions: [...actions] });
    }
    // ...or by its exact visible label ("Type x into the Username field"), when that label names one control only.
    for (const [label, selector] of uniqueLabels) {
      if (controls.some(existing => existing.selector === selector)) continue;
      const name = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b(into|in|click|check|select|press|tick)\\s+(the\\s+)?["“]?${name}["”]?\\s+(field|box|input|button|link|checkbox|tab|option)\\b`, 'i').test(goal)) controls.push({ selector, actions: [...selectors.get(selector)!] });
    }
    if (controls.length > MAX_CONTROLS_PER_TEST) { drop('More controls than one test can use.'); continue; }
    // A test whose controls were all seen together on another page, and none on its scanned start page, starts
    // there instead (6 Dec 2026, alpha: a form field from /tournaments/create was used on /tournaments).
    if (controls.length) {
      const trimPath = (value: string) => value.replace(/\/+$/, '') || '/';
      const startAt = trimPath(new URL(target).pathname);
      const scannedPages = new Set(input.discovery.pages.map(page => { try { return trimPath(new URL(page.finalUrl).pathname); } catch { return ''; } }));
      const pagesOf = controls.map(control => (controlPages.get(control.selector) ?? []).map(trimPath));
      if (scannedPages.has(startAt) && pagesOf.every(pages => pages.length && !pages.includes(startAt))) {
        const common = pagesOf[0].filter(page => pagesOf.every(pages => pages.includes(page)));
        if (common.length) target = new URL(common[0], input.appUrl).href;
      }
    }
    // A run without allowed controls cannot click or type, so a goal that needs it can only stop (6 Dec 2026, alpha).
    if (!controls.length && /\b(click|press|tap|type|fill|submit|choose|select|tick|check the box)\b/i.test(goal)) { drop('It needs to press or type into controls, but none it may use were named.'); continue; }

    const testId = crypto.randomUUID();
    const criterionId = clean(row.requirementRef, 60) || `auto-${tests.length + 1}`;
    const checks: CheckDefinition[] = [];
    for (const rawCheck of (Array.isArray(row.checks) ? row.checks : []).slice(0, MAX_CHECKS_PER_TEST)) {
      const check = (rawCheck ?? {}) as Record<string, unknown>;
      const kind = check.kind as typeof PLAN_CHECK_KINDS[number];
      const description = clean(check.description, 500) || 'Expected outcome';
      const expected = typeof check.expected === 'string' ? check.expected.trim().slice(0, 1000) : '';
      const selector = clean(check.selector, 500);
      const base = { id: `${testId.slice(0, 8)}-c${checks.length + 1}`, criterionId, description, required: true };
      if (kind === 'visible_text' && expected) {
        // The exact label of one button or link is its accessible name, which the page may display in other letter
        // case (RWA's "SIGN IN"); check that the control is visible instead (30 Nov 2026, DEF-16).
        const control = uniqueLabels.get(expected.trim().toLowerCase());
        const clickable = control && input.discovery.controls.some(item => item.selector === control && item.label?.trim() === expected.trim() && item.actions.includes('click'));
        if (clickable) checks.push({ ...base, kind: 'element_visible', selector: control });
        else checks.push({ ...base, kind, expected });
      }
      else if (kind === 'url' && expected) { const url = resolvePath(input.appUrl, expected); if (url && knownPage(url)) checks.push({ ...base, kind, expected: url }); }
      else if (kind === 'element_visible' && selectors.has(selector)) checks.push({ ...base, kind, selector });
      else if (kind === 'field_value' && selectors.has(selector)) {
        // A checkbox or radio holds "on" as its value; a planned true/false means its checked state (30 Nov 2026, DEF-14).
        const state = /^(true|checked)$/i.test(expected) ? true : /^(false|unchecked)$/i.test(expected) ? false : null;
        if (state !== null && selectors.get(selector)?.has('set_checked')) checks.push({ ...base, kind: 'field_checked', selector, expected: state });
        else checks.push({ ...base, kind, selector, expected });
      }
    }
    // A control hidden when the page loads cannot become visible in a test that presses nothing (6 Dec 2026: a
    // mobile-only menu button was expected to be visible at desktop width).
    // Later the same day: a test that only follows a link cannot open it either, so the check is kept only when the
    // test presses a visible button (a menu toggle) that might reveal it. A test whose controls are all hidden at
    // load has nothing it can press first and is dropped.
    const hiddenAtLoad = new Set(input.discovery.controls.filter(control => control.hidden).map(control => control.selector));
    const kindOf = new Map(input.discovery.controls.map(control => [control.selector, control.kind]));
    // Navigation (links and menu items) opens another page rather than revealing a control, and a control can only
    // reveal one on a page where both were seen (6 Dec 2026, alpha: pressing the "Tournaments" menu item did not show
    // a filter button hidden at desktop width, and three tests failed on it).
    const NAVIGATION = new Set(['Link', 'Menu item']);
    const sharePage = (a: string, b?: string) => {
      if (!b) return true;
      const pagesA = controlPages.get(a) ?? []; const pagesB = controlPages.get(b) ?? [];
      return !pagesA.length || !pagesB.length || pagesA.some(page => pagesB.includes(page));
    };
    const canReveal = (except?: string) => controls.some(control => control.selector !== except && !hiddenAtLoad.has(control.selector) && control.actions.includes('click')
      && !NAVIGATION.has(kindOf.get(control.selector) ?? '') && sharePage(control.selector, except));
    // A test that relies on a hidden control but has only links besides it can never press that control (the
    // run stopped twice on a mobile-only menu button).
    if (controls.some(control => hiddenAtLoad.has(control.selector)) && !canReveal()) { drop('It needs a control that is not shown when the page loads, and nothing it may press first would show it.'); continue; }
    for (let index = checks.length - 1; index >= 0; index--) {
      const check = checks[index];
      if (check.kind !== 'element_visible' || !hiddenAtLoad.has(check.selector)) continue;
      if (!canReveal(check.selector)) checks.splice(index, 1);
    }
    // A test that expects to end on a scanned page cannot see a control the scan never found there (6 Dec 2026,
    // alpha: #name_input from /tournaments/create was expected on /tournaments).
    {
      const trimPath = (value: string) => value.replace(/\/+$/, '') || '/';
      const scannedPages = new Set(input.discovery.pages.map(page => { try { return trimPath(new URL(page.finalUrl).pathname); } catch { return ''; } }));
      const endPages = checks.flatMap(check => check.kind === 'url' ? [trimPath(new URL(check.expected).pathname)] : []);
      const end = endPages.length === 1 && scannedPages.has(endPages[0]) ? endPages[0] : null;
      if (end) for (let index = checks.length - 1; index >= 0; index--) {
        const check = checks[index];
        const pages = 'selector' in check && check.selector ? (controlPages.get(check.selector) ?? []).map(trimPath) : [];
        if (pages.length && !pages.includes(end)) checks.splice(index, 1);
      }
    }
    if (!checks.length) { drop('No usable independent check.'); continue; }
    // Only checking that the start page is still open passes on a blank or crashed page (6 Dec 2026, alpha A-8).
    const samePage = (url: string) => { const a = new URL(url), b = new URL(target); return a.origin === b.origin && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '') && a.search === b.search; };
    if (checks.every(check => check.kind === 'url' && samePage(check.expected))) { drop('Its only check is that the start page opened, which says nothing about what the page shows.'); continue; }
    // Checks that already hold when the start page opens prove nothing about the test's steps (6 Dec 2026, alpha:
    // "Login overlay opens" only checked that the Login button, visible from the start, was visible).
    {
      const trimPath = (value: string) => value.replace(/\/+$/, '') || '/';
      const startAt = trimPath(new URL(target).pathname);
      const scannedStart = input.discovery.pages.some(page => { try { return trimPath(new URL(page.finalUrl).pathname) === startAt; } catch { return false; } });
      const visibleAtStart = (selector: string) => !hiddenAtLoad.has(selector) && (controlPages.get(selector) ?? []).map(trimPath).includes(startAt);
      if (scannedStart && checks.every(check => (check.kind === 'url' && samePage(check.expected)) || (check.kind === 'element_visible' && visibleAtStart(check.selector)))) { drop('Its checks already hold when the start page opens, so they say nothing about what its steps did.'); continue; }
    }

    const mission = { name, goal, targetUrl: target, maxSteps: AUTO_TEST_MAX_STEPS, checks, context: null, contextAcknowledged: false, mode: 'guided' as const };
    let validated: MissionInput;
    try {
      validated = validateMission(mission, input.projectId);
    } catch (error) {
      drop(error instanceof Error ? error.message : 'Invalid test.');
      continue;
    }
    const sourceRefs = (Array.isArray(row.sourceRefs) ? row.sourceRefs : [])
      .map(ref => ({ path: clean((ref as { path?: unknown })?.path, 500), line: Number((ref as { line?: unknown })?.line) }))
      .filter(ref => digestPaths.has(ref.path) && Number.isInteger(ref.line) && ref.line > 0)
      .slice(0, 5);
    names.add(name.toLowerCase());
    tests.push({
      id: testId, name, goal, rationale: clean(row.rationale, 600), startPath: new URL(target).pathname,
      requirementRef: clean(row.requirementRef, 60) || null, sourceRefs, controls, mission: validated,
    });
  }
  return { tests, dropped };
}

/** The model's plain-language reply in a conversation request (never a verdict). */
export function planReply(raw: unknown): string | null {
  const reply = raw && typeof raw === 'object' ? (raw as { reply?: unknown }).reply : null;
  return typeof reply === 'string' && reply.trim() ? reply.trim().slice(0, 1000) : null;
}

/** Rebuild a saved test against the app's current address; it is validated again like a new plan. */
export function presetToTest(preset: AutoTestPreset, input: { appUrl: string; projectId: string }): AutoTest | null {
  const target = resolvePath(input.appUrl, preset.startPath);
  // Empty controls are valid for saved assertion-only tests; checks still need validation below.
  if (!target || !Array.isArray(preset.controls) || !preset.checks.length) return null;
  const origin = new URL(input.appUrl).origin;
  const checks = preset.checks.map(check => check.kind === 'url' ? { ...check, expected: new URL(new URL(check.expected).pathname + new URL(check.expected).search, origin).href } : check);
  try {
    const mission = validateMission({ name: preset.name, goal: preset.goal, targetUrl: target, maxSteps: AUTO_TEST_MAX_STEPS, checks, context: null, contextAcknowledged: false, mode: 'guided' }, input.projectId);
    return { id: crypto.randomUUID(), name: preset.name, goal: preset.goal, rationale: 'Saved test.', startPath: new URL(target).pathname,
      requirementRef: preset.requirementRef, sourceRefs: preset.sourceRefs, controls: preset.controls, mission };
  } catch {
    return null;
  }
}
