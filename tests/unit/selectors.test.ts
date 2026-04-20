import { describe, it, expect } from 'vitest';
import { isLikelyValidCssSelector } from '../../apps/main/src/browser/selectors';

describe('isLikelyValidCssSelector', () => {
  it('accepts common valid CSS', () => {
    expect(isLikelyValidCssSelector('button[type="submit"]')).toBe(true);
    expect(isLikelyValidCssSelector('#submit')).toBe(true);
    expect(isLikelyValidCssSelector('.jh-btn.jh-btn--primary')).toBe(true);
    expect(isLikelyValidCssSelector('input[name="email"]')).toBe(true);
    expect(isLikelyValidCssSelector('form > button:last-child')).toBe(true);
  });

  it('accepts Playwright text-matching extensions', () => {
    expect(isLikelyValidCssSelector('button:has-text("Submit")')).toBe(true);
    expect(isLikelyValidCssSelector('text=Submit')).toBe(true);
  });

  it('rejects jQuery-style :contains() selectors', () => {
    expect(isLikelyValidCssSelector('button:contains("Submit")')).toBe(false);
    expect(isLikelyValidCssSelector('a:contains("Apply")')).toBe(false);
    expect(isLikelyValidCssSelector('button:CONTAINS("x")')).toBe(false);
  });

  it('rejects other jQuery pseudos', () => {
    expect(isLikelyValidCssSelector('button:eq(0)')).toBe(false);
  });

  it('rejects empty / whitespace / non-string inputs', () => {
    expect(isLikelyValidCssSelector('')).toBe(false);
    expect(isLikelyValidCssSelector('   ')).toBe(false);
    expect(isLikelyValidCssSelector(null as any)).toBe(false);
    expect(isLikelyValidCssSelector(undefined as any)).toBe(false);
  });
});
