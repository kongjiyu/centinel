import type { AutoTestSession } from '../autotest/types';

/**
 * Local set-up suggestions for the developer (6 Dec 2026, user request: "if something could not run, suggest a
 * fix, e.g. add xxx so that it runs locally"). Each suggestion comes from a fact Centinel saved during the check:
 * the hosted services in the manifest, the setting names the code reads, the demo accounts it found, the
 * signed-out access test and the unit test result. No AI writes these, and nothing is suggested without a fact.
 */
export type SetupSuggestion = { key: string; found: string; fix: string; gain: string };

const list = (items: string[]) => items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const quoted = (items: string[]) => items.map(item => `\`${item}\``);

export function setupSuggestions(session: AutoTestSession | null | undefined): SetupSuggestion[] {
  if (!session) return [];
  const setup = session.repository?.setup;
  const suggestions: SetupSuggestion[] = [];

  if (session.error?.reason === 'unsupported' && !session.launch) {
    suggestions.push({ key: 'start', found: 'Centinel could not find a command that starts the app.',
      fix: 'Add a `dev` or `start` script to `package.json` that starts the app on a local address.',
      gain: 'the app can be started automatically and tested in the browser' });
  }

  const services = setup?.hostedServices ?? [];
  if (services.includes('Firebase')) {
    const script = session.launch?.recipeId.match(/^node-script:([\w:.-]+)$/)?.[1];
    const manager = /\byarn\b/.test(session.launch?.label ?? '') ? 'yarn' : /\bpnpm\b/.test(session.launch?.label ?? '') ? 'pnpm' : 'npm';
    const start = `${manager} run ${script ?? 'dev'}`;
    suggestions.push({ key: 'firebase', found: 'The app uses Firebase. Centinel never sends requests to hosted services, so pages ran without Firebase data, nobody could sign in and nothing could be saved.',
      fix: 'Let the app use the Firebase Local Emulator Suite when it runs locally: call `connectAuthEmulator` / `connectFirestoreEmulator` when a setting such as `VITE_USE_FIREBASE_EMULATOR=true` is on, export demo data once with `firebase emulators:export ./seed`, and start both from one script, for example '
        + '`firebase emulators:exec --import=./seed "' + start + '"`.',
      gain: 'sign-in, lists and saving can be tested on a local copy without a real Firebase project' });
  }
  const others = services.filter(service => service !== 'Firebase');
  if (others.length) {
    suggestions.push({ key: 'hosted', found: `The app uses ${list(others)}. Centinel never sends requests to hosted services, so features that need ${others.length === 1 ? 'it' : 'them'} ran without data.`,
      fix: `Add a local mode that the \`dev\` script starts, where the app reads demo data from a local stand-in (a local server started by the same script, or mock data) instead of ${list(others)}.`,
      gain: 'those features can be tested on a local copy without the hosted service' });
  }

  if (setup && setup.envNames.length && !setup.envExample) {
    const shown = setup.envNames.slice(0, 8);
    const names = setup.envNames.length > shown.length ? `${quoted(shown).join(', ')} and ${setup.envNames.length - shown.length} more` : list(quoted(shown));
    suggestions.push({ key: 'env', found: `The code reads ${setup.envNames.length === 1 ? 'a setting' : `${setup.envNames.length}${setup.envNames.length >= 24 ? ' or more' : ''} settings`} (${names}) but the repository has no \`.env.example\`, so a fresh copy starts without ${setup.envNames.length === 1 ? 'it' : 'them'}.`,
      fix: 'Add a `.env.example` that lists every setting with safe local values (emulator or demo values, never real keys), and say in the README to copy it to `.env`.',
      gain: 'a fresh clone runs locally without guessing the settings' });
  }

  const memberPages = session.tests.find(test => test.kind === 'access')?.access?.pages ?? [];
  if (memberPages.length && setup && !setup.seededAccounts && !setup.demoAccountsDocumented) {
    const shown = memberPages.slice(0, 4).map(page => page.path);
    suggestions.push({ key: 'accounts', found: `${memberPages.length === 1 ? 'One page looks' : `${memberPages.length} pages look`} meant for signed-in users (${list(quoted(shown))}${memberPages.length > shown.length ? ' and others' : ''}), but the repository names no demo account, so ${memberPages.length === 1 ? 'it was' : 'they were'} only opened signed out.`,
      fix: 'Add demo accounts (one per role, for example a member and an admin) to seed data that the local set-up loads, with their email or username in a JSON file such as `seeds/users.json` and their demo passwords in a "Demo accounts" section of the README.',
      gain: 'pages for signed-in users and each role can be tested' });
  }

  const unit = session.tests.find(test => test.kind === 'unit')?.unit;
  if (unit && unit.present === false) {
    suggestions.push({ key: 'unit', found: 'The project has no unit tests.',
      fix: 'Add unit tests with Vitest and a `test` script of `vitest run` in `package.json`.',
      gain: 'Centinel runs them in every check and lists each failing test' });
  }
  return suggestions;
}
