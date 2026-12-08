import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserDocument = readFileSync(resolve(packageRoot, 'index.html'), 'utf8');
const desktopConfig = JSON.parse(readFileSync(resolve(packageRoot, 'src-tauri/tauri.conf.json'), 'utf8')) as {
  package: { productName: string };
  tauri: { windows: Array<{ title: string }> };
};

describe('Centinel application branding', () => {
  it('uses Centinel for browser and desktop window titles', () => {
    expect(browserDocument).toContain('<title>Centinel — QA Workstation</title>');
    expect(desktopConfig.tauri.windows[0]?.title).toBe('Centinel');
  });

  it('preserves the installed product identity during the in-app rename', () => {
    expect(desktopConfig.package.productName).toBe('ORIN');
  });
});
