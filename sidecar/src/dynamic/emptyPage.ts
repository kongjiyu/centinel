/**
 * A page with no visible text and no interactive element cannot prove anything, so no check passes on it
 * (6 Dec 2026, alpha finding A-8: address-only checks and the usability rules passed on an app that crashed
 * before rendering).
 */
export const EMPTY_PAGE_REASON = 'The page showed nothing to check: no text and no links, buttons or fields. The app may not have loaded.';

export async function pageShowsNothing(page: { evaluate<T>(fn: () => T): Promise<T> }): Promise<boolean> {
  return page.evaluate(() => {
    const text = (document.body?.innerText ?? '').trim();
    const control = document.querySelector('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [contenteditable=true]');
    return !text && !control;
  }).catch(() => false);
}
