import { describe, expect, it } from 'vitest';
import { plainReason } from './plainReason';

describe('plainReason', () => {
  it('says a refused pick was not pressed and the AI chose again', () => {
    expect(plainReason('Clicking this control was not approved in this run’s saved interaction permissions. Choose the reference of an approved control whose name matches what you intend to use.'))
      .toBe('The AI pointed at a control this test may not use. Centinel did not press it, and the AI chose again.');
  });
  it('keeps the stop wording when the refusal ended the test', () => {
    expect(plainReason('Clicking this control was not approved in this run’s saved interaction permissions.')).toBe('The AI tried to use a control this test is not allowed to use, so Centinel stopped it.');
  });
  it('explains a code review stopped by its pre-check without the internal term (alpha A-3)', () => {
    expect(plainReason('Evidence sufficiency assessment blocked this Review.')).toBe('Centinel could not prepare enough of the selected code to review it, so no AI review ran. Try a smaller folder or fewer files.');
  });
  it('shows unknown messages as they are', () => {
    expect(plainReason('Something new happened.')).toBe('Something new happened.');
    expect(plainReason('  ')).toBeNull();
  });
});
