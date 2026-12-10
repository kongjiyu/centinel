import { describe, expect, it, vi } from 'vitest';
import type { DiscoveryResult } from '../../src/dynamic/environment/controlDiscovery.js';
import type { EnvironmentProfile } from '../../src/dynamic/environment/types.js';
import type { DynamicRun, MissionInput } from '../../src/dynamic/types.js';
import { LaunchError, type LaunchedApp } from '../../src/dynamic/autonomous/launcher.js';
import { buildPlanPrompt, knownSelectors, validatePlan, type AutoTestPreset, type AutoTestRequest } from '../../src/dynamic/autonomous/planner.js';
import { newAutoTestSession, presetFromEntry, runAutoTest, scanPaths, type AutoTestDeps, type AutoTestSession } from '../../src/dynamic/autonomous/orchestrator.js';
import { handleAutoTestRoute, AutoTestRuntime } from '../../src/dynamic/autonomous/routes.js';
import { MemoryAutoTestStore } from '../../src/dynamic/autonomous/store.js';
import { vitestScript, type UnitSummary } from '../../src/dynamic/autonomous/unitTests.js';
import { autoRepeatable, exploratoryTests, FULL_SUITE, memberPageBasis } from '../../src/dynamic/autonomous/suite.js';
import type { RepoDigest } from '../../src/dynamic/autonomous/repoDigest.js';
import { ModelProviderError } from '../../src/review/retry.js';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const NO_SUITE = { smoke: false, exploratory: false, usability: false };
const digest = (overrides: Partial<RepoDigest> = {}): RepoDigest => ({
  entries: [{ path: 'server.js', kind: 'route', startLine: 40, endLine: 50, text: "if (url.pathname === '/api/login') { send(401, 'No account uses this email.') }" },
    { path: 'docs/requirements.md', kind: 'doc', startLine: 1, endLine: 5, text: 'REQ-1 Sign-in errors must say "Email or password is incorrect."' }],
  routes: [{ method: 'POST', path: '/api/login', kind: 'server', file: 'server.js', line: 42 }, { path: '/', kind: 'page', file: 'public/index.html', line: 1 }, { path: '/orders', kind: 'page', file: 'public/orders.html', line: 1 }],
  forms: [{ file: 'public/index.html', line: 10, endLine: 20, id: 'signin-form', fields: [{ tag: 'input', id: 'email', type: 'email' }, { tag: 'input', id: 'password', type: 'password' }, { tag: 'button', type: 'submit' }] }],
  fixtures: [], requirementsText: 'REQ-1 Sign-in errors must say "Email or password is incorrect."', persistenceHints: [], truncated: false, omittedCount: 0, fingerprint: 'f'.repeat(64),
  ...overrides,
});
const discovery: DiscoveryResult = { controls: [{ selector: '#discount-code', label: 'Discount', actions: ['type', 'click'], kind: 'input', page: '/' }], pages: [{ url: 'http://localhost:5000/', finalUrl: 'http://localhost:5000/', controls: 1, redirected: false }] };
const signInTest = (overrides: Record<string, unknown> = {}) => ({
  name: 'Unknown email gets the generic error', goal: 'Type nobody@example.com and wrong-password, then click Sign in.', rationale: 'REQ-1', startPath: '/', requirementRef: 'REQ-1',
  sourceRefs: [{ path: 'server.js', line: 45 }, { path: 'invented.js', line: 3 }],
  controls: [{ selector: '#email', actions: ['type'] }, { selector: '#password', actions: ['type'] }, { selector: '#signin-form button[type="submit"]', actions: ['click'] }],
  checks: [{ kind: 'visible_text', description: 'Generic error shown', expected: 'Email or password is incorrect.', selector: null }],
  ...overrides,
});
const ctx = { appUrl: 'http://localhost:5000', projectId: PROJECT, digest: digest(), discovery };

describe('Auto test planner validation', () => {
  it('accepts a grounded test, keeps known source refs and drops invented ones', () => {
    const plan = validatePlan({ tests: [signInTest()] }, ctx);
    expect(plan.dropped).toEqual([]);
    expect(plan.tests[0]).toMatchObject({ requirementRef: 'REQ-1', startPath: '/', sourceRefs: [{ path: 'server.js', line: 45 }] });
    expect(plan.tests[0].mission).toMatchObject({ targetUrl: 'http://localhost:5000/', maxSteps: 25, mode: 'guided' });
    expect(plan.tests[0].mission.checks[0]).toMatchObject({ kind: 'visible_text', criterionId: 'REQ-1', required: true });
  });

  it('allows form fields from source as controls and lists them in the prompt', () => {
    expect([...knownSelectors(digest(), discovery).keys()]).toEqual(expect.arrayContaining(['#discount-code', '#email', '#password', '#signin-form button[type="submit"]']));
    const prompt = buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery });
    expect(prompt).toContain('#email: type, click');
    expect(prompt).toContain('REQ-1');
  });

  it('drops unsafe or unverifiable tests with a reason', () => {
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Off-site', startPath: 'https://evil.example/' }),
      signInTest({ name: 'Unknown controls', controls: [{ selector: '#made-up', actions: ['click'] }] }),
      signInTest({ name: 'No checks', checks: [{ kind: 'element_visible', description: 'x', expected: null, selector: '#made-up' }] }),
      signInTest({ name: 'Secret', goal: 'Use key sk-abcdefghijklmnopqrstuvwx to sign in.' }),
      signInTest({ name: 'Cross-origin URL check', checks: [{ kind: 'url', description: 'x', expected: 'https://other.example/done', selector: null }] }),
      signInTest(), signInTest(),
    ] }, ctx);
    expect(plan.tests.map(test => test.name)).toEqual(['Unknown email gets the generic error']);
    expect(plan.dropped.map(entry => entry.name)).toEqual(['Off-site', 'Unknown controls', 'No checks', 'Secret', 'Cross-origin URL check', 'Unknown email gets the generic error']);
    expect(plan.dropped.at(-1)?.reason).toBe('Duplicate test name.');
  });

  it('drops a plan whose required permissions would be incomplete', () => {
    const plan = validatePlan({ tests: [signInTest({ controls: [{ selector: '#email', actions: ['type'] }, { selector: '#missing', actions: ['click'] }] })] }, ctx);
    expect(plan.tests).toEqual([]);
    expect(plan.dropped[0]?.reason).toMatch(/control or action was unavailable/);
  });

  it('adds a discovered control that the steps name but the plan left out (DEF-12)', () => {
    const named = validatePlan({ tests: [signInTest({ goal: 'Type WELCOME10 into the discount field (id "discount-code"), then click Sign in.' })] }, ctx);
    expect(named.tests[0].controls).toContainEqual({ selector: '#discount-code', actions: ['type', 'click'] });
    const literal = validatePlan({ tests: [signInTest({ goal: 'Type WELCOME10 into #discount-code.' })] }, ctx);
    expect(literal.tests[0].controls.map(control => control.selector)).toContain('#discount-code');
    const unnamed = validatePlan({ tests: [signInTest({ goal: 'Type a discount code.' })] }, ctx);
    expect(unnamed.tests[0].controls.map(control => control.selector)).not.toContain('#discount-code');
  });

  it('adds a control the steps name by its unique visible label, and reads true on a checkbox as its checked state (DEF-12, DEF-14)', () => {
    const withBoxes: DiscoveryResult = { ...discovery, controls: [...discovery.controls,
      { selector: '#username', label: 'Username', actions: ['type'], kind: 'input', page: '/signup' },
      { selector: 'input[name="remember"]', label: 'Remember me', actions: ['set_checked'], kind: 'checkbox', page: '/' },
      { selector: '#a', label: 'Next', actions: ['click'], kind: 'button', page: '/' }, { selector: '#b', label: 'Next', actions: ['click'], kind: 'button', page: '/' }] };
    const plan = validatePlan({ tests: [signInTest({
      goal: 'Type testuser01 into the Username field, check the Remember me checkbox, then click the Next button.',
      checks: [{ kind: 'field_value', description: 'Remembered', expected: 'true', selector: 'input[name="remember"]' }],
    })] }, { ...ctx, discovery: withBoxes });
    expect(plan.dropped).toEqual([]);
    const selectors = plan.tests[0].controls.map(control => control.selector);
    expect(selectors).toEqual(expect.arrayContaining(['#username', 'input[name="remember"]']));
    expect(selectors).not.toContain('#a'); // "Next" names two controls, so neither is added
    expect(plan.tests[0].mission.checks[0]).toMatchObject({ kind: 'field_checked', selector: 'input[name="remember"]', expected: true });
  });

  it('drops a test whose only check is that its start page opened, but keeps a url check after moving (alpha A-8)', () => {
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Tournaments page', goal: 'Open the tournaments page.', startPath: '/tournaments', controls: [], checks: [{ kind: 'url', description: 'On tournaments', expected: '/tournaments/', selector: null }] }),
      signInTest({ name: 'Sign in moves on', checks: [{ kind: 'url', description: 'Dashboard', expected: '/dashboard', selector: null }] }),
      signInTest({ name: 'Start page with text', goal: 'Open the tournaments page.', startPath: '/tournaments', controls: [], checks: [
        { kind: 'url', description: 'On tournaments', expected: '/tournaments', selector: null },
        { kind: 'visible_text', description: 'Heading', expected: 'Tournaments', selector: null }] }),
    ] }, { ...ctx, digest: digest({ routes: [...digest().routes, { path: '/tournaments', kind: 'page', file: 'src/routes.tsx', line: 3 }, { path: '/dashboard', kind: 'page', file: 'src/routes.tsx', line: 4 }] }) });
    expect(plan.tests.map(test => test.name)).toEqual(['Sign in moves on', 'Start page with text']);
    expect(plan.dropped).toContainEqual({ name: 'Tournaments page', reason: 'Its only check is that the start page opened, which says nothing about what the page shows.' });
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).toContain('the start page alone proves nothing');
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).toContain('check what the steps change');
  });

  it('marks controls hidden at load and drops a visibility check on one in a test that presses nothing', () => {
    const withMenu: DiscoveryResult = { ...discovery, controls: [...discovery.controls, { selector: '#mobile-menu', label: 'Menu', actions: ['click'], kind: 'button', page: '/', hidden: true }] };
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Menu button shows', goal: 'Open the home page.', controls: [], checks: [{ kind: 'element_visible', description: 'Menu', expected: '', selector: '#mobile-menu' }] }),
      signInTest({ name: 'Menu opens', controls: [{ selector: '#mobile-menu', actions: ['click'] }], checks: [{ kind: 'element_visible', description: 'Menu', expected: '', selector: '#mobile-menu' }] }),
    ] }, { ...ctx, discovery: withMenu });
    expect(plan.tests.map(test => test.name)).toEqual([]);
    expect(plan.dropped).toContainEqual({ name: 'Menu button shows', reason: 'No usable independent check.' });
    expect(plan.dropped).toContainEqual({ name: 'Menu opens', reason: 'It needs a control that is not shown when the page loads, and nothing it may press first would show it.' });
    const withLinks: DiscoveryResult = { ...withMenu, controls: [...withMenu.controls, { selector: '#brand', label: 'Brand', actions: ['click'], kind: 'Link', page: '/' }, { selector: '#more', label: 'More', actions: ['click'], kind: 'Button', page: '/' }] };
    const visibleCheck = [{ kind: 'element_visible', description: 'Menu', expected: '', selector: '#mobile-menu' }, { kind: 'element_visible', description: 'Brand', expected: '', selector: '#brand' }];
    const followed = validatePlan({ tests: [
      signInTest({ name: 'After the brand link', controls: [{ selector: '#brand', actions: ['click'] }], checks: visibleCheck }),
      signInTest({ name: 'After the More button', controls: [{ selector: '#more', actions: ['click'] }], checks: visibleCheck }),
      signInTest({ name: 'Menu after the brand link', controls: [{ selector: '#mobile-menu', actions: ['click'] }, { selector: '#brand', actions: ['click'] }], checks: visibleCheck }),
      signInTest({ name: 'Menu after More', controls: [{ selector: '#more', actions: ['click'] }, { selector: '#mobile-menu', actions: ['click'] }], checks: visibleCheck }),
    ] }, { ...ctx, discovery: withLinks });
    expect(followed.tests.map(test => test.mission.checks.map(check => check.selector))).toEqual([['#mobile-menu', '#brand'], ['#mobile-menu', '#brand']]);
    expect(followed.tests.map(test => test.name)).toEqual(['After the More button', 'Menu after More']);
    // Only the brand link is left to check, and it is visible from the start: that proves nothing about the steps.
    expect(followed.dropped).toEqual([
      { name: 'After the brand link', reason: 'Its checks already hold when the start page opens, so they say nothing about what its steps did.' },
      { name: 'Menu after the brand link', reason: 'It needs a control that is not shown when the page loads, and nothing it may press first would show it.' },
    ]);
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery: withMenu })).toContain('#mobile-menu: click — Menu (on /) [hidden]');
    // A menu item opens another page, and a button seen only elsewhere cannot reveal it (alpha, 6 Dec 2026: three false
    // problems expected a filter button hidden at desktop width after pressing the Tournaments menu item).
    const withNav: DiscoveryResult = { ...withMenu, controls: [...withMenu.controls,
      { selector: '#nav-tournaments', label: 'Tournaments', actions: ['click'], kind: 'Menu item', page: '/', pages: ['/'] },
      { selector: '#other-page-button', label: 'Other', actions: ['click'], kind: 'Button', page: '/records', pages: ['/records'] }] };
    const viaNav = validatePlan({ tests: [
      signInTest({ name: 'Filter after menu item', controls: [{ selector: '#nav-tournaments', actions: ['click'] }], checks: visibleCheck }),
      signInTest({ name: 'Filter after button elsewhere', controls: [{ selector: '#other-page-button', actions: ['click'] }], checks: visibleCheck }),
    ] }, { ...ctx, discovery: withNav });
    expect(viaNav.tests.flatMap(test => test.mission.checks.map(check => check.selector))).not.toContain('#mobile-menu');
  });

  it('removes an expected address the app does not have (alpha, 6 Dec 2026: /login on an app whose sign-in is a dialog)', () => {
    const routes = [...digest().routes, { path: '/users/:id', kind: 'page' as const, file: 'src/routes.tsx', line: 5 }];
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Login page opens', checks: [{ kind: 'url', description: 'Login page', expected: '/login', selector: null }] }),
      signInTest({ name: 'Profile opens', checks: [{ kind: 'url', description: 'Profile', expected: '/users/42', selector: null }] }),
      signInTest({ name: 'Orders with text', checks: [{ kind: 'url', description: 'Login page', expected: '/login', selector: null }, { kind: 'visible_text', description: 'Error', expected: 'Email or password is incorrect.', selector: null }] }),
    ] }, { ...ctx, digest: digest({ routes }) });
    expect(plan.tests.map(test => [test.name, test.mission.checks.map(check => check.kind)])).toEqual([['Profile opens', ['url']], ['Orders with text', ['visible_text']]]);
    expect(plan.dropped).toContainEqual({ name: 'Login page opens', reason: 'No usable independent check.' });
    const idle = validatePlan({ tests: [signInTest({ name: 'Click with nothing to click', controls: [] })] }, ctx);
    expect(idle.dropped).toContainEqual({ name: 'Click with nothing to click', reason: 'It needs to press or type into controls, but none it may use were named.' });
    // Without known routes every address is accepted.
    const open = validatePlan({ tests: [signInTest({ name: 'Login page opens', checks: [{ kind: 'url', description: 'Login page', expected: '/login', selector: null }] })] }, { ...ctx, digest: digest({ routes: [] }), discovery: { ...discovery, pages: [] } });
    expect(open.tests).toHaveLength(1);
  });

  it('starts a test where its controls were seen and tells the AI those pages (alpha, 6 Dec 2026)', () => {
    const scanned: DiscoveryResult = {
      controls: [
        { selector: '#name_input', label: 'Name', actions: ['type'], kind: 'Text field', page: '/tournaments/create', pages: ['/tournaments/create'] },
        { selector: '#brand', label: 'Brand', actions: ['click'], kind: 'Link', page: '/', pages: ['/', '/tournaments', '/tournaments/create'] },
      ],
      pages: ['/', '/tournaments', '/tournaments/create'].map(path => ({ url: `http://localhost:5000${path}`, finalUrl: `http://localhost:5000${path}`, controls: 1, redirected: false })),
    };
    const routes = [...digest().routes, { path: '/tournaments', kind: 'page' as const, file: 'src/routes.tsx', line: 2 }, { path: '/tournaments/create', kind: 'page' as const, file: 'src/routes.tsx', line: 3 }];
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Filter by name', startPath: '/tournaments', controls: [{ selector: '#name_input', actions: ['type'] }], checks: [{ kind: 'field_value', description: 'Typed', expected: 'Cup', selector: '#name_input' }] }),
      signInTest({ name: 'Brand from tournaments', startPath: '/tournaments', controls: [{ selector: '#brand', actions: ['click'] }], checks: [{ kind: 'url', description: 'Home', expected: '/', selector: null }] }),
    ] }, { ...ctx, digest: digest({ routes }), discovery: scanned });
    expect(plan.tests.map(test => test.startPath)).toEqual(['/tournaments/create', '/tournaments']);
    const misplaced = validatePlan({ tests: [signInTest({ name: 'Tournaments list', startPath: '/', controls: [{ selector: '#brand', actions: ['click'] }], checks: [
      { kind: 'url', description: 'List', expected: '/tournaments', selector: null }, { kind: 'element_visible', description: 'Filter', expected: '', selector: '#name_input' }] })] }, { ...ctx, digest: digest({ routes }), discovery: scanned });
    expect(misplaced.tests[0].mission.checks.map(check => check.kind)).toEqual(['url']);
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery: scanned })).toContain('#brand: click — Brand (on /, /tournaments, /tournaments/create)');
  });

  it('checks that a button is visible instead of expecting its label as page text (DEF-16)', () => {
    const withButton: DiscoveryResult = { ...discovery, controls: [...discovery.controls, { selector: 'button[data-test="signin-submit"]', label: 'Sign In', actions: ['click'], kind: 'button', page: '/signin' }] };
    const plan = validatePlan({ tests: [signInTest({ checks: [
      { kind: 'visible_text', description: 'Still on sign in', expected: 'Sign In', selector: null },
      { kind: 'visible_text', description: 'Error', expected: 'Username or password is invalid', selector: null },
    ] })] }, { ...ctx, discovery: withButton });
    expect(plan.tests[0].mission.checks.map(check => check.kind)).toEqual(['element_visible', 'visible_text']);
    expect(plan.tests[0].mission.checks[0]).toMatchObject({ selector: 'button[data-test="signin-submit"]' });
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).toContain('Check only what is on the page after the last step');
    const focused = buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery, focus: 'Browse tournaments.' });
    expect(focused).toContain('focus on, in their own words: """Browse tournaments."""');
    expect(focused).toContain('Plan up to');
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).not.toContain('focus on');
  });

  it('drops a test that compares two moments, because checks see only the final page (DEF-18)', () => {
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Compare errors', goal: '1. Type a wrong email. 2. Click Sign in. 3. Record the error message. 4. Type a wrong password. 5. Compare the error message with the one from step 3.' }),
      signInTest({ name: 'One outcome', goal: 'Type nobody@example.com and wrong-password, then click Sign in.' }),
      signInTest({ name: 'Two outcomes', goal: 'Type "nobody@example.com" into the Email field. Type "x" into the Password field. Click "Sign in". Confirm the error appears. Reload the page. Type "demo@example.com" into the Email field. Click "Sign in" again. Confirm the same error appears.' }),
      signInTest({ name: 'Press twice', goal: 'Click "Add to cart" for Ceramic Mug, then click it again. Confirm the cart shows Ceramic Mug × 2.' }),
    ] }, ctx);
    expect(plan.tests.map(test => test.name)).toEqual(['One outcome', 'Press twice']);
    expect(plan.dropped).toEqual([{ name: 'Compare errors', reason: expect.stringMatching(/only the final page/) }, { name: 'Two outcomes', reason: expect.stringMatching(/two outcomes/) }]);
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).toContain('Never write a test that compares two moments');
  });

  it('drops a sign-in with an existing account whose goal does not quote the account details (9 Dec 2026)', () => {
    const plan = validatePlan({ tests: [
      signInTest({ name: 'Vague demo sign-in', goal: 'Enter the demo account credentials in the sign-in form and submit.' }),
      signInTest({ name: 'Sign in as alex', goal: 'Sign in as alex, add Steel Water Bottle to the cart and place the order.' }),
      signInTest({ name: 'Code only quoted', goal: 'Sign in as the demo shopper, type "SAVE999" into the discount field and place the order.' }),
      signInTest({ name: 'Quoted demo sign-in', goal: 'Type "demo@example.com" into the Email field. Type "demo-pass" into the Password field. Click Sign in.\nSign in as the demo shopper is now done.' }),
      signInTest({ name: 'Made-up wrong account', goal: 'Submit the sign-in form with a non-existent email and a wrong password.' }),
    ] }, ctx);
    expect(plan.tests.map(test => test.name)).toEqual(['Quoted demo sign-in', 'Made-up wrong account']);
    expect(plan.dropped.map(item => item.name)).toEqual(['Vague demo sign-in', 'Sign in as alex', 'Code only quoted']);
    expect(plan.dropped[0].reason).toMatch(/exact account details/);
    expect(buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery })).toContain('The browser agent never sees the repository');
  });

  it('turns relative URL checks into app URLs and never trusts missing plans', () => {
    const plan = validatePlan({ tests: [signInTest({ checks: [{ kind: 'url', description: 'Lands on orders', expected: '/orders', selector: null }] })] }, ctx);
    expect(plan.tests[0].mission.checks[0]).toMatchObject({ kind: 'url', expected: 'http://localhost:5000/orders' });
    expect(validatePlan(null, ctx)).toEqual({ tests: [], dropped: [] });
  });

  it('scans page routes and plain GET routes, never APIs or parameterised paths', () => {
    expect(scanPaths(digest({ routes: [...digest().routes, { method: 'GET', path: '/products/:id', kind: 'server', file: 's', line: 1 }, { method: 'GET', path: '/about', kind: 'server', file: 's', line: 2 }] }))).toEqual(['/orders', '/about']);
  });
});
type Fake = { deps: AutoTestDeps; launches: Array<{ recipeId?: string; port?: number }>; stopped: number[]; runs: Map<string, DynamicRun>; saved: AutoTestSession[]; data: string[]; missions: MissionInput[] };
function fakes(options: { verdicts?: string[]; tests?: number; persistence?: boolean; portHonored?: boolean; failLaunch?: boolean } = {}): Fake {
  let port = 6000;
  const launches: Fake['launches'] = []; const stopped: number[] = []; const runs = new Map<string, DynamicRun>(); const saved: AutoTestSession[] = []; const data: string[] = []; const missions: MissionInput[] = [];
  let runIndex = 0;
  const verdicts = options.verdicts ?? ['passed', 'failed', 'passed', 'passed'];
  const deps: AutoTestDeps = {
    digest: async () => digest(options.persistence ? { persistenceHints: [{ kind: 'database_url', detail: 'DATABASE_URL', file: '.env.example' }] } : {}),
    launch: async input => {
      if (options.failLaunch) throw Object.assign(new Error('Missing DATABASE_URL'), {});
      launches.push({ recipeId: input.recipeId, port: input.port });
      input.onEvent?.({ stage: 'detected', recipe: { id: 'node-entry:server.js', kind: 'node_entry', framework: 'node', label: 'node server.js', needsInstall: false, portStrategy: 'env', score: 1 }, detection: { folder: '/repo', recipes: [] } });
      const assigned = input.port ?? port++;
      return { recipe: { id: 'node-entry:server.js', kind: 'node_entry', framework: 'node', label: 'node server.js', needsInstall: false, portStrategy: 'env', score: 1 }, detection: { folder: '/repo', recipes: [] },
        server: { url: `http://localhost:${assigned}`, port: assigned, portHonored: options.portHonored ?? true, pid: 1, logs: () => '', exited: new Promise(() => {}), stop: async () => { stopped.push(assigned); } } } as LaunchedApp;
    },
    discover: async () => discovery,
    generate: async () => ({ tests: Array.from({ length: options.tests ?? 4 }, (_, index) => signInTest({ name: `Test ${index + 1}` })) }),
    explainFailure: async () => 'The server returns a different message for unknown emails (likely server.js:45).',
    saveEnvironment: async (value, id) => ({ ...value, id: id ?? `env-${value.name}`, projectId: PROJECT, version: 1, updatedBy: 'u', updatedAt: '' }) as EnvironmentProfile,
    recordData: async (id, kind) => { data.push(`${kind}:${id}`); },
    saveMission: async mission => { missions.push(mission); return { missionId: `m${missions.length}`, revisionId: `r${missions.length}` }; },
    startRun: async ({ idempotencyKey }) => {
      const id = `run-${++runIndex}`;
      const verdict = verdicts[(runIndex - 1) % verdicts.length];
      runs.set(id, { id, idempotencyKey, state: verdict === 'blocked' ? 'blocked' : 'running', verdict: verdict === 'blocked' ? 'not_tested' : verdict, reason: null, checks: [{ checkId: 'c', criterionId: 'REQ-1', verdict, observed: 'No account uses this email.', reason: '', evidenceIds: ['e'], checkedAt: '' }] } as unknown as DynamicRun);
      return id;
    },
    getRun: async id => { const run = runs.get(id)!; if (run.state === 'running') run.state = 'completed'; return structuredClone(run); },
    cancelRun: async id => { const run = runs.get(id)!; run.state = 'cancelled'; },
    save: async session => { saved.push(session); },
    sleep: async () => undefined,
  };
  return { deps, launches, stopped, runs, saved, data, missions };
}

describe('Auto test orchestrator', () => {
  it('preserves the saved Browser provider stop without retrying or admitting another test', async () => {
    const fake = fakes({ verdicts: ['blocked'], tests: 2 });
    const getRun = fake.deps.getRun;
    const { PROVIDER_PAUSE_MESSAGES } = await import('../../src/review/providerPause.js');
    fake.deps.getRun = async id => ({ ...await getRun(id), reason: PROVIDER_PAUSE_MESSAGES.billing_required, checks: [] });
    const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(result.error).toEqual({ reason: 'provider_paused', message: PROVIDER_PAUSE_MESSAGES.billing_required });
    expect(result.tests.map(test => test.state)).toEqual(['blocked', 'not_tested']);
    expect(result.tests[0].firstAttempt).toBeUndefined();
    expect(fake.runs.size).toBe(1);
  });
  it('allows the started app\'s other local ports, such as its API, as localhost origins', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    const origins: string[][] = [];
    const save = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { origins.push(value.allowedOrigins); return save(value, id); };
    fake.deps.appPorts = async app => [app.server.port, 7101];
    const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(result.stage).toBe('completed');
    expect(origins[0]).toEqual(['http://localhost:6000', 'http://localhost:7101', 'http://127.0.0.1:7101']);
  });
  it('keeps allowing a port the app opened earlier after a restart, before its API listens again', async () => {
    const fake = fakes({ tests: 2, verdicts: ['passed'] });
    const origins: string[][] = [];
    const save = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { origins.push(value.allowedOrigins); return save(value, id); };
    let calls = 0;
    fake.deps.appPorts = async app => (++calls === 1 ? [app.server.port, 7101] : [app.server.port]);
    await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(origins).toHaveLength(2);
    expect(origins[1]).toContain('http://localhost:7101');
  });
  it('asks the model once more after an empty plan answer, and stops after a second one', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    const generate = fake.deps.generate;
    let calls = 0;
    const empty = () => new ModelProviderError('Model returned an empty structured response', { code: 'malformed_response', malformed: true, retryable: true });
    fake.deps.generate = async input => { calls++; if (calls === 1) throw empty(); return generate(input); };
    const ok = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(calls).toBe(2);
    expect(ok.stage).toBe('completed');
    const again = fakes({ tests: 1, verdicts: ['passed'] });
    let tries = 0;
    again.deps.generate = async () => { tries++; throw empty(); };
    const failed = await runAutoTest(newAutoTestSession({ id: 'b'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), again.deps, new AbortController().signal);
    expect(tries).toBe(2);
    expect(failed.stage).toBe('failed');
  });
  it('does not ask again after a capacity stop while planning', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    let tries = 0;
    fake.deps.generate = async () => { tries++; throw new ModelProviderError('Capacity unavailable', { code: 'quota_exhausted', retryable: false }); };
    await runAutoTest(newAutoTestSession({ id: 'c'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(tries).toBe(1);
  });
  it('asks once for corrected versions of dropped tests and validates the answer the same way (9 Dec 2026)', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    const prompts: string[] = [];
    const weak = signInTest({ name: 'Weak check', checks: [{ kind: 'url', description: 'Still home', expected: '/', selector: null }] });
    fake.deps.generate = async input => {
      prompts.push(input.prompt);
      return prompts.length === 1
        ? { tests: [signInTest({ name: 'Kept' }), weak, signInTest({ name: 'Kept' })] }
        : { tests: [signInTest({ name: 'Kept' }), signInTest({ name: 'Weak check' }), { ...weak, name: 'Still weak' }] };
    };
    const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('"Weak check": Its only check is that the start page opened');
    expect(prompts[1]).not.toContain('"Kept": Duplicate');
    expect(prompts[1]).toContain('do not repeat them: "Kept"');
    expect(result.tests.map(test => test.name)).toEqual(['Kept', 'Weak check']);
    expect(result.dropped.map(item => item.name)).toEqual(['Still weak', 'Kept']);
  });
  it('keeps the first plan when the revision answer fails, and never revises a typed request', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    let calls = 0;
    fake.deps.generate = async () => { if (++calls === 2) throw new Error('unreadable'); return { tests: [signInTest({ name: 'Kept' }), signInTest({ name: 'Weak', checks: [] })] }; };
    const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(calls).toBe(2);
    expect(result.tests.map(test => test.name)).toEqual(['Kept']);
    expect(result.dropped).toEqual([{ name: 'Weak', reason: 'No usable independent check.' }]);
    const typed = fakes({ tests: 1, verdicts: ['passed'] });
    let typedCalls = 0;
    typed.deps.generate = async () => { typedCalls++; return { tests: [signInTest({ name: 'Weak', checks: [] })] }; };
    const typedResult = await runAutoTest(newAutoTestSession({ id: 'b'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE, request: { text: 'Test sign-in', base: null, history: [] } }), typed.deps, new AbortController().signal);
    expect(typedResult.error?.reason).toBe('unsupported');
    expect(typedCalls).toBe(1);
  });
  it('points a goal that names the scanned app\'s address at the lane\'s own copy (9 Dec 2026)', async () => {
    const fake = fakes({ tests: 2, verdicts: ['passed'] });
    fake.deps.generate = async () => ({ tests: [1, 2].map(index => signInTest({ name: `Test ${index}`, goal: 'Go to http://localhost:6000/. Type "nobody@example.com" and "wrong-password", then click Sign in.' })) });
    await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 2, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    const origins = fake.missions.map(mission => new URL(mission.targetUrl).origin);
    expect(new Set(origins).size).toBe(2);
    for (const mission of fake.missions) expect(mission.goal).toBe(`Go to ${new URL(mission.targetUrl).origin}/. Type "nobody@example.com" and "wrong-password", then click Sign in.`);
  });
  it('keeps only the app\'s own origin when its ports cannot be read', async () => {
    const fake = fakes({ tests: 1, verdicts: ['passed'] });
    const origins: string[][] = [];
    const save = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { origins.push(value.allowedOrigins); return save(value, id); };
    fake.deps.appPorts = async () => { throw new Error('lsof unavailable'); };
    await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(origins[0]).toEqual(['http://localhost:6000']);
  });
  it('bounds cancellation recovery and admits no later tests when a child cannot confirm stopping', async () => {
    const fake = fakes({ persistence: true });
    let time = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
    const getRun = fake.deps.getRun;
    fake.deps.getRun = async id => ({ ...await getRun(id), state: 'running' });
    fake.deps.cancelRun = vi.fn().mockRejectedValue(new Error('cancel unavailable'));
    fake.deps.sleep = async () => { time += 60 * 60_000; };
    try {
      const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1 }), fake.deps, new AbortController().signal);
      expect(result.stage).toBe('failed');
      expect(result.error?.message).toContain('could not confirm stopping');
      expect(fake.missions).toHaveLength(1);
      expect(fake.deps.cancelRun).toHaveBeenCalledOnce();
    } finally { clock.mockRestore(); }
  });
  it('stops later tests when the explanation provider reports exhausted capacity', async () => {
    const fake = fakes({ persistence: true });
    fake.deps.explainFailure = vi.fn().mockRejectedValue(new ModelProviderError('Capacity unavailable', { code: 'quota_exhausted', retryable: false }));
    const original = fake.deps.getRun;
    fake.deps.getRun = async id => ({ ...await original(id), state: 'completed', verdict: 'failed' });
    const result = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(result.stage).toBe('failed');
    expect(result.error?.reason).toBe('provider_paused');
    expect(fake.deps.explainFailure).toHaveBeenCalledOnce();
    expect(fake.missions).toHaveLength(1);
  });
  it('stops before launching the app when a progress checkpoint cannot be saved', async () => {
    const fake = fakes();
    fake.deps.save = vi.fn().mockRejectedValue(new Error('progress unavailable'));
    await expect(runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo' }), fake.deps, new AbortController().signal))
      .rejects.toThrow('progress unavailable');
    expect(fake.launches).toHaveLength(0);
    expect(fake.missions).toHaveLength(0);
  });
  it('runs every test in isolated parallel lanes and summarises from Run verdicts', async () => {
    // The fifth run confirms the failed test.
    const fake = fakes({ verdicts: ['passed', 'failed', 'passed', 'passed', 'failed'] });
    const session = await runAutoTest(newAutoTestSession({ id: 'a'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(session.stage).toBe('completed');
    expect(session.lanes.map(lane => lane.id)).toEqual(['lane-1', 'lane-2', 'lane-3']);
    expect(new Set(session.tests.map(test => test.laneId)).size).toBe(3);
    expect(session.summary).toMatchObject({ passed: 3, failed: 1, blocked: 0 });
    expect(session.tests.find(test => test.state === 'failed')?.explanation).toContain('server.js:45');
    // Each lane test after the first restarts that lane's app on the same port, and every app is stopped.
    expect(fake.launches.filter(launch => launch.port !== undefined)).toHaveLength(2);
    expect(fake.stopped.length).toBe(fake.launches.length);
    // Every run is prepared before and cleaned after, including the confirming run.
    expect(fake.data.filter(entry => entry.startsWith('preparation'))).toHaveLength(5);
    expect(fake.data.filter(entry => entry.startsWith('cleanup'))).toHaveLength(5);
    // Missions point at the lane's own app.
    expect(new Set(fake.missions.map(mission => new URL(mission.targetUrl).port)).size).toBe(3);
    expect(fake.saved.at(-1)?.stage).toBe('completed');
  });

  it('falls back to one lane when the app keeps data outside its process or ignores PORT', async () => {
    for (const option of [{ persistence: true }, { portHonored: false }]) {
      const session = await runAutoTest(newAutoTestSession({ id: 'b'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', suite: NO_SUITE }), fakes(option).deps, new AbortController().signal);
      expect(session.lanes).toHaveLength(1);
      expect(session.laneNote).toBeTruthy();
      expect(session.summary?.limitations).toContain(session.laneNote);
    }
  });

  it('reports blocked runs honestly and fails with the start-up log when the app cannot start', async () => {
    const blocked = await runAutoTest(newAutoTestSession({ id: 'c'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fakes({ verdicts: ['blocked'], tests: 2 }).deps, new AbortController().signal);
    expect(blocked.summary).toMatchObject({ passed: 0, failed: 0, blocked: 2 });
    const failed = await runAutoTest(newAutoTestSession({ id: 'd'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', suite: NO_SUITE }), fakes({ failLaunch: true }).deps, new AbortController().signal);
    expect(failed).toMatchObject({ stage: 'failed', error: { message: 'Missing DATABASE_URL' } });
  });

  it('fails clearly when the AI writes no usable test', async () => {
    const fake = fakes();
    fake.deps.generate = async () => ({ tests: [signInTest({ controls: [{ selector: '#nope', actions: ['click'] }] })] });
    const session = await runAutoTest(newAutoTestSession({ id: 'e'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(session).toMatchObject({ stage: 'failed', dropped: [{ reason: 'A required control or action was unavailable or duplicated.' }] });
    expect(fake.stopped).toHaveLength(1);
  });

  it('cancels running work and stops every app', async () => {
    const fake = fakes({ tests: 4 });
    const controller = new AbortController();
    const getRun = fake.deps.getRun;
    fake.deps.getRun = async id => { controller.abort(); const run = fake.runs.get(id)!; return run.state === 'cancelled' ? structuredClone(run) : { ...structuredClone(run), state: 'running' } as DynamicRun; };
    void getRun;
    const session = await runAutoTest(newAutoTestSession({ id: 'f'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', suite: NO_SUITE }), fake.deps, controller.signal);
    expect(session.stage).toBe('cancelled');
    expect(session.tests.every(test => test.state === 'cancelled')).toBe(true);
    expect(fake.stopped.length).toBe(fake.launches.length);
  });
});

describe('Auto test routes', () => {
  const route = (method: string, pathname: string, body: Record<string, unknown> = {}, extra: Partial<Parameters<typeof handleAutoTestRoute>[1]> = {}) => handleAutoTestRoute(
    { method, pathname, readBody: async () => body },
    { ownerId: 'u', store: new MemoryAutoTestStore(), runtime: new AutoTestRuntime(), requireMember: async () => undefined, defaultFolder: async () => process.cwd(), createDeps: async () => fakes().deps, ...extra },
  );

  it.each(['ask', 'auto'] as const)('publishes an owner-only startup question and accepts one matching answer in %s mode', async startupPermission => {
    const store = new MemoryAutoTestStore();
    const runtime = new AutoTestRuntime();
    const fake = fakes({ tests: 1 });
    const installed = vi.fn();
    const launch = fake.deps.launch;
    fake.deps.launch = async input => {
      if (!await input.approveInstall?.({ command: 'npm ci', packages: ['vite'], packageCount: 1 })) throw new LaunchError('install_declined', 'Installation paused');
      installed();
      return launch(input);
    };
    const root = `/projects/${PROJECT}/dynamic/autonomous`;
    const deps = { store, runtime, createDeps: async () => ({ ...fake.deps, save: (session: AutoTestSession) => store.save(session) }) };
    const started = await route('POST', root, { startupPermission, lanes: 1 }, deps) as { status: number; body: AutoTestSession };
    const url = `${root}/${started.body.id}`;
    try {
      const question = await vi.waitFor(async () => {
        const current = await route('GET', url, {}, deps) as { body: AutoTestSession };
        expect(current.body.startupQuestion).toMatchObject({ command: 'npm ci', packages: ['vite'] });
        return current.body.startupQuestion!;
      });
      expect(installed).not.toHaveBeenCalled();
      expect((await route('GET', url, {}, { ...deps, ownerId: 'other' }) as { body: AutoTestSession }).body.startupQuestion).toBeUndefined();
      expect(await route('POST', `${url}/startup-answer`, { questionId: question.id, choice: 'install' }, { ...deps, ownerId: 'other' })).toMatchObject({ status: 403 });
      expect(await route('POST', `${url}/startup-answer`, { questionId: 'stale', choice: 'install' }, deps)).toMatchObject({ status: 409 });
      expect(await route('POST', `${url}/startup-answer`, { questionId: question.id, choice: 'install' }, deps)).toMatchObject({ status: 202 });
      expect(await route('POST', `${url}/startup-answer`, { questionId: question.id, choice: 'install' }, deps)).toMatchObject({ status: 409 });
      await vi.waitFor(() => expect(installed).toHaveBeenCalledOnce());
    } finally { await runtime.stopAll(); }
  });

  it('lets a newer check by the same person replace one still waiting for the install answer, but not another member (alpha A-5)', async () => {
    const store = new MemoryAutoTestStore();
    const runtime = new AutoTestRuntime();
    const fake = fakes({ tests: 1 });
    fake.deps.launch = async input => { await input.approveInstall?.({ command: 'npm ci', packages: ['vite'], packageCount: 1 }); throw new LaunchError('install_declined', 'Installation paused'); };
    const root = `/projects/${PROJECT}/dynamic/autonomous`;
    const deps = { store, runtime, createDeps: async () => ({ ...fake.deps, save: (session: AutoTestSession) => store.save(session) }) };
    try {
      const first = await route('POST', root, { startupPermission: 'ask', lanes: 1 }, deps) as { body: AutoTestSession };
      await vi.waitFor(async () => expect((await route('GET', `${root}/${first.body.id}`, {}, deps) as { body: AutoTestSession }).body.startupQuestion).toBeTruthy());
      expect(await route('POST', root, { startupPermission: 'ask', lanes: 1 }, { ...deps, ownerId: 'other' })).toMatchObject({ status: 409 });
      expect(await route('POST', root, { focus: '   ' }, deps)).toMatchObject({ status: 400 });
      expect(runtime.isActive(first.body.id)).toBe(true);
      const second = await route('POST', root, { startupPermission: 'ask', lanes: 1 }, deps) as { status: number; body: AutoTestSession };
      expect(second.status).toBe(202);
      expect(runtime.isActive(first.body.id)).toBe(false);
      await vi.waitFor(async () => expect((await route('GET', `${root}/${second.body.id}`, {}, deps) as { body: AutoTestSession }).body.startupQuestion).toBeTruthy());
    } finally { await runtime.stopAll(); }
  });

  it('keeps the fixed tests for a full check with a test focus, but not for a typed request (6 Dec 2026)', async () => {
    const root = `/projects/${PROJECT}/dynamic/autonomous`;
    const runtime = new AutoTestRuntime();
    try {
      const focused = await route('POST', root, { focus: ' Browse tournaments and sign in. ', lanes: 1 }, { runtime }) as { body: AutoTestSession };
      expect(focused.body).toMatchObject({ focus: 'Browse tournaments and sign in.', suite: { smoke: true, exploratory: false, usability: true } });
      expect(focused.body.request).toBeUndefined();
      await runtime.stopAll();
      const typed = await route('POST', root, { request: 'Check sign-in.', lanes: 1 }, { runtime }) as { body: AutoTestSession };
      expect(typed.body.suite).toBeUndefined();
      expect(typed.body.focus).toBeUndefined();
    } finally { await runtime.stopAll(); }
    expect(await route('POST', root, { focus: 'a', request: 'b' })).toMatchObject({ status: 400 });
    expect(await route('POST', root, { focus: '   ' })).toMatchObject({ status: 400 });
  });

  it('rejects non-members before anything else, including the live stream', async () => {
    const requireMember = vi.fn(async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); });
    await expect(route('GET', `/projects/${PROJECT}/dynamic/autonomous/${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}/live`, {}, { requireMember })).rejects.toThrow('Forbidden');
    await expect(route('POST', `/projects/${PROJECT}/dynamic/autonomous`, { folder: process.cwd() }, { requireMember })).rejects.toThrow('Forbidden');
  });

  it('starts a session for a real folder, refuses missing folders and a second concurrent run', async () => {
    const store = new MemoryAutoTestStore(); const runtime = new AutoTestRuntime();
    let release: () => void = () => undefined;
    const slow = fakes(); slow.deps.digest = () => new Promise(resolve => { release = () => resolve(digest()); });
    const deps = { store, runtime, createDeps: async () => slow.deps };
    const started = await route('POST', `/projects/${PROJECT}/dynamic/autonomous`, { folder: process.cwd(), lanes: 2 }, deps) as { status: number; body: AutoTestSession };
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ laneLimit: 2, stage: 'reading' });
    expect(await route('POST', `/projects/${PROJECT}/dynamic/autonomous`, { folder: process.cwd() }, deps)).toMatchObject({ status: 409 });
    expect(await route('POST', `/projects/${PROJECT}/dynamic/autonomous`, { folder: '/definitely/missing' }, deps)).toMatchObject({ status: 400 });
    expect(await route('POST', `/projects/${PROJECT}/dynamic/autonomous`, { folder: 'relative/path' }, deps)).toMatchObject({ status: 400 });
    expect(await route('GET', `/projects/${PROJECT}/dynamic/autonomous/${started.body.id}/live`, {}, deps)).toEqual({ live: { projectId: PROJECT, sessionId: started.body.id } });
    release();
    await runtime.cancel(started.body.id);
  });

  it('marks a session left running by a restarted sidecar as interrupted', async () => {
    const store = new MemoryAutoTestStore();
    const stale = newAutoTestSession({ id: '22222222-2222-4222-8222-222222222222', projectId: PROJECT, ownerId: 'u', folder: '/repo' });
    stale.stage = 'testing';
    stale.tests = [{ id: 't', name: 'x', goal: 'g', rationale: '', requirementRef: null, sourceRefs: [], checks: [], startPath: '/', state: 'running' }];
    await store.save(stale);
    const response = await route('GET', `/projects/${PROJECT}/dynamic/autonomous/${stale.id}`, {}, { store }) as { body: AutoTestSession };
    expect(response.body).toMatchObject({ stage: 'failed', error: { reason: 'interrupted' }, tests: [{ state: 'not_tested' }] });
  });
});

describe('Auto test from the project conversation', () => {
  const request = (text: string, extra: Partial<AutoTestRequest> = {}): AutoTestRequest => ({ text, base: null, history: [], ...extra });

  it('writes the prompt around the person’s request, reuses earlier messages and allows their test data', () => {
    const prompt = buildPlanPrompt({ ...ctx, request: request('Test that a wrong password shows the generic error', { history: ['Use admin@test.com / test123'] }) });
    expect(prompt).toContain('"""Test that a wrong password shows the generic error"""');
    expect(prompt).toContain('- Use admin@test.com / test123');
    expect(prompt).toContain('given by the person');
    expect(prompt).not.toContain('Cover the most important user journeys');
  });

  it('asks for one complete revision when changing an existing test', () => {
    const base: AutoTestPreset = { name: 'Coupon', goal: 'Apply SAVE10', startPath: '/', requirementRef: null, sourceRefs: [], checks: [{ id: 'c1', criterionId: 'x', description: 'Total', required: true, kind: 'visible_text', expected: '$10.80' }], controls: [{ selector: '#discount-code', actions: ['type'] }] };
    const prompt = buildPlanPrompt({ ...ctx, request: request('Also check an expired code', { base }) });
    expect(prompt).toContain('Return ONE complete revised test');
    expect(prompt).toContain('visible_text = $10.80');
  });

  it('runs at most three tests for a request and keeps the model reply and test controls', async () => {
    const fake = fakes();
    fake.deps.generate = async () => ({ reply: 'I wrote a test for the sign-in error.', tests: Array.from({ length: 5 }, (_, index) => signInTest({ name: `Test ${index + 1}` })) });
    const session = await runAutoTest(newAutoTestSession({ id: '3'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, request: request('Test sign-in errors') }), fake.deps, new AbortController().signal);
    expect(session.stage).toBe('completed');
    expect(session.tests).toHaveLength(3);
    expect(session.reply).toBe('I wrote a test for the sign-in error.');
    expect(session.tests[0].controls?.map(control => control.selector)).toContain('#email');
    expect(presetFromEntry(session.tests[0])).toMatchObject({ name: 'Test 1', startPath: '/' });
  });

  it('marks only clicked controls repeatable, and passes that to the environment', async () => {
    const plan = validatePlan({ tests: [signInTest({ controls: [{ selector: '#email', actions: ['type'], repeatable: true }, { selector: '#signin-form button[type="submit"]', actions: ['click'], repeatable: true }] })] }, ctx);
    expect(plan.tests[0].controls).toEqual([{ selector: '#email', actions: ['type'] }, { selector: '#signin-form button[type="submit"]', actions: ['click'], repeatable: true }]);
    const fake = fakes({ tests: 1 });
    const saved: unknown[] = [];
    const saveEnvironment = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { saved.push(value.actionPolicy); return saveEnvironment(value, id); };
    fake.deps.generate = async () => ({ reply: '', tests: [signInTest({ controls: [{ selector: '#signin-form button[type="submit"]', actions: ['click'], repeatable: true }] })] });
    await runAutoTest(newAutoTestSession({ id: '9'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, request: request('Click sign in twice') }), fake.deps, new AbortController().signal);
    expect(saved[0]).toMatchObject({ interactions: [{ selector: '#signin-form button[type="submit"]', actions: ['click'], repeatable: true }] });
  });

  it('answers a question in words and runs nothing', async () => {
    const fake = fakes();
    fake.deps.generate = async () => ({ reply: 'That needs a database check, which the browser cannot see.', tests: [] });
    const session = await runAutoTest(newAutoTestSession({ id: '4'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', request: request('Is the database encrypted?') }), fake.deps, new AbortController().signal);
    expect(session).toMatchObject({ stage: 'completed', tests: [], reply: 'That needs a database check, which the browser cannot see.' });
    expect(fake.runs.size).toBe(0);
    expect(fake.stopped.length).toBe(fake.launches.length);
  });

  it('runs saved tests again without exploring or asking the model', async () => {
    const fake = fakes();
    const generate = vi.fn(fake.deps.generate); const discover = vi.fn(fake.deps.discover);
    fake.deps.generate = generate; fake.deps.discover = discover;
    const preset: AutoTestPreset = { name: 'Saved sign-in', goal: 'Sign in', startPath: '/', requirementRef: 'REQ-1', sourceRefs: [], checks: [{ id: 'c1', criterionId: 'REQ-1', description: 'Error', required: true, kind: 'url', expected: 'http://localhost:1234/login' }], controls: [{ selector: '#email', actions: ['type'] }] };
    const session = await runAutoTest(newAutoTestSession({ id: '5'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, presets: [preset], planning: false }), fake.deps, new AbortController().signal);
    expect(generate).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
    expect(session.tests.map(test => test.name)).toEqual(['Saved sign-in']);
    // The saved URL check is moved to the app's current address.
    expect(fake.missions[0].checks[0]).toMatchObject({ expected: `${new URL(fake.missions[0].targetUrl).origin}/login` });
  });

  it('reruns saved assertion-only tests without adding fixed suite tests', async () => {
    const entry: Parameters<typeof presetFromEntry>[0] = {
      id: 'assertion-only', name: 'Welcome page appears', goal: 'Check the current page.', rationale: '', requirementRef: null,
      sourceRefs: [], checks: [{ id: 'c1', criterionId: 'REQ-1', description: 'Welcome text appears.', required: true, kind: 'visible_text', expected: 'Welcome' }],
      startPath: '/', state: 'failed', controls: [],
    };
    const preset = presetFromEntry(entry);
    expect(preset).toMatchObject({ name: entry.name, controls: [] });
    if (!preset) throw new Error('Assertion-only saved test was not reusable.');
    for (const kind of ['smoke', 'exploratory', 'usability', 'unit'] as const) {
      expect(presetFromEntry({ ...entry, kind })).toBeNull();
    }

    const fake = fakes();
    const generate = vi.fn(fake.deps.generate);
    const discover = vi.fn(fake.deps.discover);
    fake.deps.generate = generate;
    fake.deps.discover = discover;
    const policies: unknown[] = [];
    const saveEnvironment = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (environment, id) => {
      policies.push(environment.actionPolicy);
      return saveEnvironment(environment, id);
    };
    const session = await runAutoTest(newAutoTestSession({ id: '5b'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, presets: [preset], planning: false }), fake.deps, new AbortController().signal);

    expect(session.stage).toBe('completed');
    expect(session.suite).toBeUndefined();
    expect(session.tests.map(test => test.name)).toEqual([entry.name]);
    expect(session.tests[0].controls).toEqual([]);
    expect(fake.missions[0].checks).toMatchObject([{ kind: 'visible_text', expected: 'Welcome' }]);
    expect(policies[0]).toMatchObject({ interactions: [] });
    expect(discover).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('validates conversation requests and loads the test being changed', async () => {
    const store = new MemoryAutoTestStore(); const runtime = new AutoTestRuntime();
    const earlier = newAutoTestSession({ id: '66666666-6666-4666-8666-666666666666', projectId: PROJECT, ownerId: 'u', folder: '/repo', request: request('Use admin@test.com / test123') });
    earlier.stage = 'completed';
    earlier.tests = [{ id: '77777777-7777-4777-8777-777777777777', name: 'Coupon', goal: 'Apply SAVE10', rationale: '', requirementRef: null, sourceRefs: [], startPath: '/', state: 'passed',
      checks: [{ id: 'c1', criterionId: 'x', description: 'Total', required: true, kind: 'visible_text', expected: '$10.80' }], controls: [{ selector: '#discount-code', actions: ['type'] }] }];
    await store.save(earlier);
    let created: AutoTestSession | null = null;
    const deps = { store, runtime, createDeps: async (_project: string, session: AutoTestSession) => { created = session; return fakes().deps; } };
    const url = `/projects/${PROJECT}/dynamic/autonomous`;
    expect(await route('POST', url, { folder: process.cwd(), request: '   ' }, deps)).toMatchObject({ status: 400 });
    expect(await route('POST', url, { folder: process.cwd(), base: { sessionId: earlier.id, testId: earlier.tests[0].id } }, deps)).toMatchObject({ status: 400 });
    expect(await route('POST', url, { folder: process.cwd(), request: 'x', base: { sessionId: earlier.id, testId: '88888888-8888-4888-8888-888888888888' } }, deps)).toMatchObject({ status: 404 });
    const started = await route('POST', url, { folder: process.cwd(), request: 'Also check an expired code', base: { sessionId: earlier.id, testId: earlier.tests[0].id } }, deps) as { status: number; body: AutoTestSession };
    expect(started.status).toBe(202);
    expect(created!.laneLimit).toBe(1);
    expect(created!.request).toMatchObject({ text: 'Also check an expired code', base: { name: 'Coupon' }, history: ['Use admin@test.com / test123'] });
    await runtime.cancel(started.body.id);
  });

  function route(method: string, pathname: string, body: Record<string, unknown>, extra: Partial<Parameters<typeof handleAutoTestRoute>[1]>) {
    return handleAutoTestRoute({ method, pathname, readBody: async () => body },
      { ownerId: 'u', store: new MemoryAutoTestStore(), runtime: new AutoTestRuntime(), requireMember: async () => undefined, defaultFolder: async () => process.cwd(), createDeps: async () => fakes().deps, ...extra });
  }
});

describe('Full check fixed tests (smoke, exploratory, usability)', () => {
  const healthy = { status: 200, pageErrors: 0, consoleErrors: 0, serverErrors: 0, messages: [] };
  const scanned = (home = healthy, other = healthy): DiscoveryResult => ({
    controls: [
      { selector: '#discount-code', label: 'Discount', actions: ['type'], kind: 'Text field', page: '/' },
      { selector: 'a[href="/orders"]', label: 'Orders', actions: ['click'], kind: 'Link', page: '/' },
      { selector: '#buy', label: 'Buy now', actions: ['click'], kind: 'Button', page: '/' },
      { selector: '#logout', label: 'Log out', actions: ['click'], kind: 'Button', page: '/' },
      { selector: '#checkout', label: 'Place order', actions: ['click'], kind: 'Button', page: '/' },
    ],
    pages: [
      { url: 'http://localhost:6000/', finalUrl: 'http://localhost:6000/', controls: 4, redirected: false, health: home },
      { url: 'http://localhost:6000/orders', finalUrl: 'http://localhost:6000/orders', controls: 0, redirected: false, health: other },
    ],
  });
  function withSuite(discoveryResult: DiscoveryResult, usabilityFailures = 0) {
    const fake = fakes({ verdicts: ['passed'], tests: 1 });
    const healthRequests: Array<boolean | undefined> = [];
    fake.deps.discover = async (_url, _paths, options) => { healthRequests.push(options?.collectHealth); return discoveryResult; };
    const explain = vi.fn(async () => 'AI text');
    fake.deps.explainFailure = explain;
    const start = fake.deps.startRun;
    fake.deps.startRun = async input => {
      const id = await start(input);
      const mission = fake.missions.at(-1)!;
      const run = fake.runs.get(id)!;
      if (mission.mode === 'exploratory') run.exploration = {
        // The same Orders link appears on every screen; it is one control, not three.
        states: ['s1', 's2', 's3'].map(id => ({ id, controls: [{ ref: 'e1', role: 'link', name: 'Orders', selector: 'a[href="/orders"]' }, { ref: 'e2', role: 'textbox', name: 'Discount', selector: '#discount-code' }] })),
        actions: [{ status: 'dispatched', beforeStateId: 's1', targetRef: 'e1' }, { status: 'blocked', beforeStateId: 's2' }], unvisitedControls: [{}, {}, {}, {}, {}], truncated: false,
      } as unknown as DynamicRun['exploration'];
      if (mission.usability) run.usability = { schemaVersion: 1, config: mission.usability, keyboardActions: 3, assessedAt: '', limitations: ['Persona simulation is not a real-user study.'],
        observations: [
          ...Array.from({ length: usabilityFailures }, (_, index) => ({ ruleId: 'labels', persona: 'first_time', kind: 'deterministic', verdict: 'failed', expected: '', observed: '', controlRef: `c${index}`, evidenceIds: [] })),
          { ruleId: 'focus', persona: 'first_time', kind: 'deterministic', verdict: 'uncertain', expected: '', observed: '', controlRef: 'c9', evidenceIds: [] },
        ] } as unknown as DynamicRun['usability'];
      return id;
    };
    return { fake, healthRequests, explain };
  }

  it('runs no exploration in a full check (10 Dec 2026)', async () => {
    const { fake } = withSuite(scanned());
    const session = await runAutoTest(newAutoTestSession({ id: '4'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1 }), fake.deps, new AbortController().signal);
    expect(session.suite).toEqual({ smoke: true, exploratory: false, usability: true, unit: true });
    expect(fake.missions.some(mission => mission.mode === 'exploratory')).toBe(false);
    expect(session.tests.some(test => test.kind === 'exploratory')).toBe(false);
  });

  it('adds a smoke test, one exploration and one usability run when a suite asks for exploration', async () => {
    const { fake, healthRequests, explain } = withSuite(scanned(healthy, { status: 500, pageErrors: 1, consoleErrors: 0, serverErrors: 0, messages: ['TypeError: x is undefined'] }), 2);
    const session = await runAutoTest(newAutoTestSession({ id: '5'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: { ...FULL_SUITE, exploratory: true } }), fake.deps, new AbortController().signal);
    expect(session.suite).toEqual({ smoke: true, exploratory: true, usability: true, unit: true });
    expect(healthRequests).toEqual([true]);
    expect(session.tests.map(test => [test.kind ?? 'planned', test.state])).toEqual([['smoke', 'failed'], ['exploratory', 'passed'], ['planned', 'passed'], ['usability', 'failed']]);
    const [smoke, explore, , usability] = session.tests;
    expect(smoke.smoke?.pages).toEqual([
      { path: '/', status: 200, ok: true, problem: null },
      { path: '/orders', status: 500, ok: false, problem: 'The page answered with HTTP 500. 1 script error on the page. First message: TypeError: x is undefined' },
    ]);
    expect(smoke.runId).toBeUndefined();
    const exploreMission = fake.missions.find(mission => mission.mode === 'exploratory')!;
    expect(exploreMission.maxSteps).toBe(25);
    expect(explore.exploration).toEqual({ screens: 3, actions: 1, untried: 0, outOfScope: 1, seen: 2, truncated: false });
    expect(explore.controls).toBeUndefined();
    expect(usability.usability?.failures).toEqual([{ rule: 'labels', expected: expect.any(String), observed: '2 controls have no label or name.', count: 2 }]);
    expect(fake.missions.find(mission => mission.usability)?.usability).toMatchObject({ persona: 'first_time', rules: ['labels', 'keyboard', 'focus'] });
    expect(explain).not.toHaveBeenCalled();
    expect(presetFromEntry(usability)).toBeNull();
    expect(session.tests.filter(test => test.kind).every(test => presetFromEntry(test) === null)).toBe(true);
    expect(session.summary).toMatchObject({ passed: 2, failed: 2 });
    expect(session.summary?.limitations.join(' ')).toMatch(/Exploration is bounded/);
  });

  it('adds a signed-out access test that fails a member page showing a form without a sign-in message', async () => {
    const result = scanned();
    result.pages = [
      { url: 'http://localhost:6000/', finalUrl: 'http://localhost:6000/', controls: 4, redirected: false, health: healthy, access: { fields: 0, fieldNames: [], signInPrompt: false } },
      { url: 'http://localhost:6000/tournaments/create', finalUrl: 'http://localhost:6000/tournaments/create', controls: 3, redirected: false, health: healthy, access: { fields: 3, fieldNames: ['Name', 'Venue', 'Fee'], signInPrompt: false } },
      { url: 'http://localhost:6000/notifications', finalUrl: 'http://localhost:6000/notifications', controls: 0, redirected: false, health: healthy, access: { fields: 0, fieldNames: [], signInPrompt: true } },
      { url: 'http://localhost:6000/admin/users', finalUrl: 'http://localhost:6000/', controls: 0, redirected: true, health: healthy, access: { fields: 0, fieldNames: [], signInPrompt: false } },
    ];
    const { fake } = withSuite(result);
    const session = await runAutoTest(newAutoTestSession({ id: '6'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1 }), fake.deps, new AbortController().signal);
    const access = session.tests.find(test => test.kind === 'access')!;
    expect(session.tests.slice(0, 2).map(test => test.kind)).toEqual(['smoke', 'access']);
    expect(access).toMatchObject({ name: 'Signed-out visitors cannot open member pages', state: 'failed', reason: '1 of 3 pages showed a form to a signed-out visitor.' });
    expect(access.access?.pages.map(page => [page.path, page.outcome, page.ok])).toEqual([
      ['/tournaments/create', 'form_shown', false], ['/notifications', 'sign_in_prompt', true], ['/admin/users', 'redirected', true],
    ]);
    expect(access.access?.pages[0]).toMatchObject({ basis: 'the address contains “create”', fieldNames: ['Name', 'Venue', 'Fee'] });
    expect(access.runId).toBeUndefined();
    expect(presetFromEntry(access)).toBeNull();
    expect(session.summary?.limitations.join(' ')).toMatch(/judges which pages are for signed-in users from their address only/);
  });

  it('adds no access test when no scanned address looks like a page for signed-in users', async () => {
    const result = scanned();
    result.pages = [{ url: 'http://localhost:6000/', finalUrl: 'http://localhost:6000/', controls: 4, redirected: false, health: healthy, access: { fields: 2, fieldNames: ['Email'], signInPrompt: false } }];
    const { fake } = withSuite(result);
    const session = await runAutoTest(newAutoTestSession({ id: '7'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1 }), fake.deps, new AbortController().signal);
    expect(session.tests.some(test => test.kind === 'access')).toBe(false);
    expect(['/', '/register', '/records', '/tournaments', '/forgot-password'].map(memberPageBasis)).toEqual([null, null, null, null, null]);
    expect(['/admin/carousel', '/admin/developer-setting', '/my-profile', '/account', '/tournaments/42/edit'].map(path => !!memberPageBasis(path))).toEqual([true, true, true, true, true]);
  });

  it('lets the exploration click only safe controls', async () => {
    const { fake } = withSuite(scanned());
    const policies: unknown[] = [];
    const save = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { policies.push(value.actionPolicy); return save(value, id); };
    await runAutoTest(newAutoTestSession({ id: '6'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: { ...FULL_SUITE, exploratory: true } }), fake.deps, new AbortController().signal);
    expect(policies[0]).toMatchObject({ interactions: [{ selector: 'a[href="/orders"]', actions: ['click'], repeatable: true }] });
  });

  it('stops before writing tests when the first page answers with a server error', async () => {
    const { fake } = withSuite(scanned({ status: 502, pageErrors: 0, consoleErrors: 0, serverErrors: 0, messages: [] }));
    const generate = vi.fn(fake.deps.generate);
    fake.deps.generate = generate;
    const session = await runAutoTest(newAutoTestSession({ id: '7'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo' }), fake.deps, new AbortController().signal);
    expect(generate).not.toHaveBeenCalled();
    expect(fake.runs.size).toBe(0);
    expect(session.stage).toBe('completed');
    expect(session.tests.map(test => [test.kind, test.state])).toEqual([['smoke', 'failed']]);
    expect(session.summary).toMatchObject({ failed: 1 });
  });

  it('runs no fixed tests for a typed request', async () => {
    const session = newAutoTestSession({ id: '8'.repeat(36), projectId: PROJECT, ownerId: 'u', folder: '/repo', request: { text: 'Test sign-in', base: null, history: [] } });
    expect(session.suite).toBeUndefined();
  });
});

describe('Full check smoke result when planning fails', () => {
  it('keeps the smoke test result when the model is unavailable', async () => {
    const fake = fakes();
    fake.deps.discover = async () => ({ controls: [], pages: [{ url: 'http://localhost:6000/', finalUrl: 'http://localhost:6000/', controls: 0, redirected: false, health: { status: 200, pageErrors: 0, consoleErrors: 0, serverErrors: 0, messages: [] } }] });
    fake.deps.generate = async () => { throw new Error('The selected Codex model is unavailable.'); };
    const session = await runAutoTest(newAutoTestSession({ id: '9a'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo' }), fake.deps, new AbortController().signal);
    expect(session.stage).toBe('failed');
    expect(session.tests.map(test => [test.kind, test.state])).toEqual([['smoke', 'passed']]);
  });
});

describe('Full check project unit tests', () => {
  const summary = (outcome: UnitSummary['outcome'], failures: UnitSummary['failures'] = []): UnitSummary => ({ outcome, script: 'test:unit', framework: 'Vitest 3.2.4', counts: { total: 3, passed: 3 - failures.length, failed: failures.length, skipped: 0 }, failures, reason: 'r' });
  it('runs them beside the browser tests and records Vitest’s own result', async () => {
    const fake = fakes({ verdicts: ['passed'], tests: 1 });
    const folders: string[] = [];
    fake.deps.runUnitTests = async ({ folder }) => { folders.push(folder); return summary('failed', [{ file: 'src/a.test.ts', name: 'adds', message: 'expected 2 to be 3' }]); };
    const session = await runAutoTest(newAutoTestSession({ id: 'ab'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: { smoke: false, exploratory: false, usability: false, unit: true } }), fake.deps, new AbortController().signal);
    expect(folders).toEqual(['/repo']);
    const unit = session.tests.find(test => test.kind === 'unit')!;
    expect(unit).toMatchObject({ state: 'failed', name: 'Project unit tests', unit: { failures: [{ file: 'src/a.test.ts' }] } });
    expect(presetFromEntry(unit)).toBeNull();
    expect(session.summary).toMatchObject({ passed: 1, failed: 1 });
  });

  it('reports an unsupported test setup as not tested, never as a pass', async () => {
    const fake = fakes({ verdicts: ['passed'], tests: 1 });
    fake.deps.runUnitTests = async () => ({ ...summary('unsupported'), counts: null });
    const session = await runAutoTest(newAutoTestSession({ id: 'ac'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: { smoke: false, exploratory: false, usability: false, unit: true } }), fake.deps, new AbortController().signal);
    expect(session.tests.find(test => test.kind === 'unit')?.state).toBe('not_tested');
  });

  it('picks a plain Vitest script and ignores shell-wrapped ones', () => {
    expect(vitestScript({ scriptNames: ['test', 'test:unit', 'test:unit:ci', 'lint'], scriptDefinitions: { test: 'yarn cypress:open', 'test:unit': 'vitest', 'test:unit:ci': 'vitest --run', lint: 'eslint .' } })).toBe('test:unit:ci');
    expect(vitestScript({ scriptNames: ['test'], scriptDefinitions: { test: 'vitest --coverage && echo done' } })).toBeNull();
    expect(vitestScript({ scriptNames: ['test'], scriptDefinitions: { test: 'jest' } })).toBeNull();
  });
});


describe('Covering more of the app (19 Nov 2026)', () => {
  it('lets ordinary buttons be pressed more than once, but keeps one click for orders, payment and submit', () => {
    expect(autoRepeatable({ selector: '#product-list > li:nth-of-type(1) > button', actions: ['click'] }, 'Add to cart — Ceramic Mug')).toBe(true);
    expect(autoRepeatable({ selector: '#checkout', actions: ['click'] }, 'Place order')).toBe(false);
    expect(autoRepeatable({ selector: '#pay', actions: ['click'] }, 'Pay now')).toBe(false);
    expect(autoRepeatable({ selector: 'form button[type="submit"]', actions: ['click'] }, undefined)).toBe(false);
    expect(autoRepeatable({ selector: '#email', actions: ['type'] }, 'Email')).toBe(false);
  });

  it('passes the repeat-click rule to each test’s permissions', async () => {
    const fake = fakes({ tests: 1 });
    fake.deps.discover = async () => ({ ...discovery, controls: [...discovery.controls, { selector: '#signin-form button[type="submit"]', label: 'Sign in', actions: ['click'], kind: 'Button', page: '/' }] });
    const saved: unknown[] = [];
    const save = fake.deps.saveEnvironment;
    fake.deps.saveEnvironment = async (value, id) => { saved.push(value.actionPolicy); return save(value, id); };
    await runAutoTest(newAutoTestSession({ id: 'ad'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    expect(saved[0]).toMatchObject({ interactions: expect.arrayContaining([{ selector: '#signin-form button[type="submit"]', actions: ['click'], repeatable: true }, { selector: '#email', actions: ['type'] }]) });
  });

  it('runs a test that could not run once more on a fresh app, and keeps the first attempt', async () => {
    const fake = fakes({ verdicts: ['blocked', 'passed'], tests: 1 });
    const session = await runAutoTest(newAutoTestSession({ id: 'ae'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    const [entry] = session.tests;
    expect(entry.state).toBe('passed');
    expect(entry.firstAttempt).toMatchObject({ runId: 'run-1', reason: null, state: 'blocked' });
    expect(entry.runId).toBe('run-2');
    expect([...fake.runs.values()].map(run => run.idempotencyKey)).toEqual([`autotest:aeaeaeae:${entry.id}`, `autotest:aeaeaeae:${entry.id}:retry`]);
    const twice = fakes({ verdicts: ['blocked'], tests: 1 });
    const again = await runAutoTest(newAutoTestSession({ id: 'af'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), twice.deps, new AbortController().signal);
    expect(again.tests[0].state).toBe('blocked');
    expect(twice.runs.size).toBe(2);
  });

  it('starts exploration where most of its controls are, preferring the home page on a tie', () => {
    const controls = [
      { selector: '#brand', label: 'Brand', actions: ['click'], kind: 'Link', page: '/', pages: ['/', '/admin/create'] },
      { selector: '#records', label: 'Records', actions: ['click'], kind: 'Link', page: '/', pages: ['/', '/admin/create'] },
      { selector: '#pick-date', label: 'Pick date', actions: ['click'], kind: 'Button', page: '/admin/create', pages: ['/admin/create'] },
    ] as DiscoveryResult['controls'];
    expect(exploratoryTests({ appUrl: 'http://localhost:5000', projectId: PROJECT, discovery: { controls, pages: [] } })[0].startPath).toBe('/admin/create');
    const tie = controls.map(control => control.selector === '#pick-date' ? { ...control, pages: ['/admin/create', '/'] } : control);
    expect(exploratoryTests({ appUrl: 'http://localhost:5000', projectId: PROJECT, discovery: { controls: tie, pages: [] } })[0].startPath).toBe('/');
  });

  it('splits the buttons across up to three explorations that share the navigation links', () => {
    const controls = [
      { selector: 'a[href="/orders"]', label: 'Orders', actions: ['click'], kind: 'Link', page: '/' },
      ...Array.from({ length: 9 }, (_, index) => ({ selector: `#b${index}`, label: `Add ${index}`, actions: ['click'], kind: 'Button', page: '/' })),
      { selector: '#checkout', label: 'Place order', actions: ['click'], kind: 'Button', page: '/' },
      { selector: '#google', label: 'Continue with Google', actions: ['click'], kind: 'Button', page: '/' },
      { selector: '#mobile-menu', label: 'Open navigation', actions: ['click'], kind: 'Button', page: '/', hidden: true },
    ] as DiscoveryResult['controls'];
    const runs = exploratoryTests({ appUrl: 'http://localhost:5000', projectId: PROJECT, discovery: { controls, pages: [] } });
    expect(runs.map(run => run.name)).toEqual(['Explore the app (1 of 3)', 'Explore the app (2 of 3)', 'Explore the app (3 of 3)']);
    const buttons = runs.map(run => run.controls.map(control => control.selector).filter(selector => selector.startsWith('#b')));
    expect(buttons).toEqual([['#b0', '#b1', '#b2'], ['#b3', '#b4', '#b5'], ['#b6', '#b7', '#b8']]);
    expect(runs.every(run => run.controls.some(control => control.selector === 'a[href="/orders"]'))).toBe(true);
    expect(JSON.stringify(runs)).not.toContain('#checkout');
    expect(JSON.stringify(runs)).not.toContain('#mobile-menu');
    expect(JSON.stringify(runs)).not.toContain('#google');
    expect(runs.every(run => run.mission.mode === 'exploratory' && !run.goal.includes('Add 0'))).toBe(true);
  });

  it('counts a confirmed failure on expected text the repository never contains as unclear (alpha, 6 Dec 2026)', async () => {
    const run = async (grounded: boolean) => {
      const fake = fakes({ verdicts: ['failed'], tests: 1 });
      let checkId = 'c';
      const save = fake.deps.save;
      fake.deps.save = async session => { checkId = session.tests[0]?.checks[0]?.id ?? checkId; await save(session); };
      const getRun = fake.deps.getRun;
      fake.deps.getRun = async id => { const result = await getRun(id); return { ...result, checks: (result.checks ?? []).map(check => ({ ...check, checkId })) }; };
      const asked: string[][] = [];
      fake.deps.groundText = async (_folder, texts) => { asked.push(texts); return texts.map(() => grounded); };
      const session = await runAutoTest(newAutoTestSession({ id: (grounded ? 'c1' : 'c2').repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
      return { test: session.tests[0], asked };
    };
    const invented = await run(false);
    expect(invented.test.state).toBe('uncertain');
    expect(invented.test.reason).toContain('does not appear in the app\'s code or requirements');
    expect(invented.asked[0]).toEqual(['Email or password is incorrect.']);
    expect((await run(true)).test.state).toBe('failed');
  });

  it('confirms a failure with a second run; one failure and one pass is unclear, not a problem', async () => {
    const twice = fakes({ verdicts: ['failed'], tests: 1 });
    const confirmed = await runAutoTest(newAutoTestSession({ id: 'b1'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), twice.deps, new AbortController().signal);
    expect(confirmed.tests[0]).toMatchObject({ state: 'failed', runId: 'run-2', firstAttempt: { state: 'failed', runId: 'run-1' } });
    expect(twice.runs.size).toBe(2);
    const flaky = fakes({ verdicts: ['failed', 'passed'], tests: 1 });
    const unclear = await runAutoTest(newAutoTestSession({ id: 'b2'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), flaky.deps, new AbortController().signal);
    expect(unclear.tests[0].state).toBe('uncertain');
    expect(unclear.tests[0].reason).toContain('failed once and passed once');
    expect(unclear.summary).toMatchObject({ failed: 0, uncertain: 1 });
    const lost = fakes({ verdicts: ['failed', 'blocked'], tests: 1 });
    const kept = await runAutoTest(newAutoTestSession({ id: 'b3'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), lost.deps, new AbortController().signal);
    expect(kept.tests[0]).toMatchObject({ state: 'failed', runId: 'run-1' });
  });

  it('confirms a failure that followed a run that could not finish (DEF-6)', async () => {
    const fake = fakes({ verdicts: ['blocked', 'failed', 'passed'], tests: 1 });
    const session = await runAutoTest(newAutoTestSession({ id: 'b4'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), fake.deps, new AbortController().signal);
    const [entry] = session.tests;
    expect(entry).toMatchObject({ state: 'uncertain', runId: 'run-3', blockedAttempt: { state: 'blocked', runId: 'run-1' }, firstAttempt: { state: 'failed', runId: 'run-2' } });
    expect([...fake.runs.values()].map(run => run.idempotencyKey)).toEqual([`autotest:b4b4b4b4:${entry.id}`, `autotest:b4b4b4b4:${entry.id}:retry`, `autotest:b4b4b4b4:${entry.id}:confirm`]);
    const real = fakes({ verdicts: ['blocked', 'failed', 'failed'], tests: 1 });
    const confirmed = await runAutoTest(newAutoTestSession({ id: 'b5'.repeat(18), projectId: PROJECT, ownerId: 'u', folder: '/repo', lanes: 1, suite: NO_SUITE }), real.deps, new AbortController().signal);
    expect(confirmed.tests[0]).toMatchObject({ state: 'failed', runId: 'run-3' });
    expect(real.runs.size).toBe(3);
  });

  it('asks the plan for text the page can show and exact click counts', () => {
    const prompt = buildPlanPrompt({ appUrl: 'http://localhost:5000', digest: digest(), discovery });
    expect(prompt).toContain('Do not expect error messages from server routes the page never calls');
    expect(prompt).toContain('Say exactly how many times to press each control');
  });
});
