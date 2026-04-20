import { describe, it, expect } from 'vitest';
import { normalizeCompanySlug } from '../../../apps/main/src/research/types';

describe('normalizeCompanySlug', () => {
  it.each([
    ['Stripe', 'stripe'],
    ['Stripe, Inc.', 'stripe'],
    ['Anthropic PBC', 'anthropic'],
    ['Hugging Face', 'hugging-face'],
    ['OpenAI', 'openai'],
    ['  Rails  Co.  ', 'rails'],
    ['GitLab Inc', 'gitlab'],
    ['Foo Holdings Inc, LLC', 'foo-holdings'],
    ['ACME GmbH', 'acme'],
    ['X.AI Corp.', 'x-ai'],
    ['', ''],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeCompanySlug(input)).toBe(expected);
  });
});
