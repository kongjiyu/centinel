import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repositoryTexts, requirementSections, textIsGrounded, textsFromCode } from '../../src/dynamic/autonomous/textGrounding.js';

describe('expected text grounding', () => {
  it('reads complete strings and markup text from code', () => {
    expect(textsFromCode('const t = "Sign In Required"; <Modal title="Login"><h1>Reset   Password</h1></Modal> `Send ${x}` \'It\\\'s ok\'')).toEqual(expect.arrayContaining(['Sign In Required', 'Login', 'Reset Password', "It's ok"]));
  });

  it('accepts complete code texts and requirement documents, but not part of a longer string or other docs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grounding-'));
    try {
      fs.mkdirSync(path.join(root, 'src'));
      fs.mkdirSync(path.join(root, 'docs'));
      fs.writeFileSync(path.join(root, 'src', 'Nav.tsx'), 'export const Nav = () => <Modal title="Login"><Result title="Sign In Required" /></Modal>;');
      fs.writeFileSync(path.join(root, 'docs', 'requirements.md'), 'REQ-1 Sign-in errors must say "Email or password is incorrect."');
      fs.writeFileSync(path.join(root, 'CLAUDE.md'), '| Forgot Password | /forgot-password |');
      fs.mkdirSync(path.join(root, 'node_modules', 'lib'), { recursive: true });
      fs.writeFileSync(path.join(root, 'node_modules', 'lib', 'index.js'), 'const t = "Forgot Password";');
      const texts = await repositoryTexts(root);
      expect(textIsGrounded(texts, 'Login')).toBe(true);
      expect(textIsGrounded(texts, 'Email or password is incorrect.')).toBe(true);
      expect(textIsGrounded(texts, 'Sign In')).toBe(false);
      expect(textIsGrounded(texts, 'Forgot Password')).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('takes a text found only in documents from the test\'s own requirement section when one exists (9 Dec 2026)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grounding-'));
    try {
      fs.mkdirSync(path.join(root, 'docs'));
      fs.writeFileSync(path.join(root, 'app.js'), 'el.textContent = "Order not found.";');
      fs.writeFileSync(path.join(root, 'docs', 'requirements.md'), '# Reqs\n\n## REQ-1 Sign-in\n\n- Show "Email or password is incorrect."\n\n## REQ-4 Order privacy\n\n- Return "Order not found."\n- Keep details private.\n');
      const texts = await repositoryTexts(root);
      expect(textIsGrounded(texts, 'Email or password is incorrect.', 'REQ-1')).toBe(true);
      expect(textIsGrounded(texts, 'Email or password is incorrect.', 'REQ-4')).toBe(false);
      expect(textIsGrounded(texts, 'Order not found.', 'REQ-1')).toBe(true);
      expect(textIsGrounded(texts, 'Keep details private.', 'REQ-4')).toBe(true);
      expect(textIsGrounded(texts, 'Email or password is incorrect.', 'REQ-9')).toBe(true);
      expect(textIsGrounded(texts, 'Email or password is incorrect.', null)).toBe(true);
      expect([...requirementSections('REQ-2 Catalogue: show prices\n**REQ-3** Checkout\nmore').keys()]).toEqual(['REQ-2', 'REQ-3']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
