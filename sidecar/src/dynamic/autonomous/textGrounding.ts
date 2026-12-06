import fs from 'node:fs';
import path from 'node:path';
import { walkLocalRepository } from '../../applicationApi.js';
import { isSecretLikePath, readContained } from './repoDigest.js';

/**
 * Whether an expected page text has any source in the repository (6 Dec 2026, alpha run on Sport-Stacking-Website).
 * The AI planning a test cannot see dialogs or every page's wording, and twice expected text the app never shows
 * ("Sign In" for a dialog titled "Login"). A rerun cannot catch that, because an invented text fails every time.
 * A text counts as grounded when it is one complete string or markup text in the app's code, or appears in a
 * requirements or specification document. Text that comes only from data (a database, an API, translations
 * loaded at run time) is not grounded here, so such a failure becomes unclear rather than a problem.
 */
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|astro|hbs|ejs|pug|py|rb|php|erb|jinja2?|twig)$/i;
const REQUIREMENT_DOC = /(?:requirement|spec|prd|acceptance|user[-_ ]?stor)[^/]*\.(?:md|txt|rst|adoc)$/i;
const SKIP = /(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.next|out|vendor)\//;
const MAX_FILES = 3000;

const norm = (value: string) => value.replace(/\s+/g, ' ').trim();

export type RepositoryTexts = { literals: Set<string>; docs: string[] };

export function textsFromCode(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1|`((?:\\.|[^`\\$]|\$(?!\{))*)`/g)) found.push(match[2] ?? match[3] ?? '');
  for (const match of text.matchAll(/>([^<>{}]+)</g)) found.push(match[1]);
  return found.map(value => norm(value.replace(/\\(["'`\\])/g, '$1'))).filter(Boolean);
}

export async function repositoryTexts(folder: string): Promise<RepositoryTexts> {
  const root = fs.realpathSync(folder);
  const walked = await walkLocalRepository(root, 20_000);
  const literals = new Set<string>();
  const docs: string[] = [];
  let read = 0;
  for (const file of walked.files) {
    if (read >= MAX_FILES) break;
    if (SKIP.test(file.path) || isSecretLikePath(file.path)) continue;
    const doc = REQUIREMENT_DOC.test(path.posix.basename(file.path));
    if (!doc && !CODE.test(file.path)) continue;
    if (/(?:^|\/)(?:__tests__|tests?|e2e|cypress)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file.path)) continue;
    const text = readContained(root, file.path);
    if (text === null) continue;
    read++;
    if (doc) docs.push(norm(text));
    else for (const value of textsFromCode(text)) literals.add(value);
  }
  return { literals, docs };
}

export function textIsGrounded(texts: RepositoryTexts, expected: string): boolean {
  const wanted = norm(expected);
  if (!wanted) return true;
  return texts.literals.has(wanted) || texts.docs.some(doc => doc.includes(wanted));
}
