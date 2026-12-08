import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserDocument = readFileSync(resolve(packageRoot, 'index.html'), 'utf8');
const desktopConfig = JSON.parse(readFileSync(resolve(packageRoot, 'src-tauri/tauri.conf.json'), 'utf8')) as {
  package: { productName: string };
  tauri: { bundle: { identifier: string }; windows: Array<{ title: string }> };
};

describe('Centinel application branding', () => {
  it('uses Centinel for browser and desktop window titles', () => {
    expect(browserDocument).toContain('<title>Centinel — QA Workstation</title>');
    expect(desktopConfig.tauri.windows[0]?.title).toBe('Centinel');
  });

  it('uses Centinel for the installer and preserves the app identifier', () => {
    expect(desktopConfig.package.productName).toBe('Centinel');
    expect(desktopConfig.tauri.bundle.identifier).toBe('com.centinel.app');
  });
});
