import { describe, it, expect } from 'vitest';
import {
  normalizeQuestion,
  hashQuestion,
} from '../../apps/main/src/flows/qa-memory-normalize';

describe('normalizeQuestion', () => {
  it('lowercases', () => {
    expect(normalizeQuestion('Are You 18?')).toBe('are you 18');
  });
  it('strips punctuation and symbols', () => {
    expect(normalizeQuestion('Are you 18+?!')).toBe('are you 18');
  });
  it('collapses whitespace', () => {
    expect(normalizeQuestion('  have   you  worked  ')).toBe('have you worked');
  });
  it('matches punctuation-different variants', () => {
    expect(normalizeQuestion('Are you 18+?')).toBe(normalizeQuestion('ARE YOU 18+ ???'));
  });
  it('normalizes unicode curly quotes', () => {
    expect(normalizeQuestion('Isn\u2019t it great?')).toBe(normalizeQuestion("Isn't it great?"));
  });
  it('keeps truly different questions distinct', () => {
    expect(normalizeQuestion('Are you 18+?')).not.toBe(normalizeQuestion('Are you 21+?'));
  });
});

describe('hashQuestion', () => {
  it('is deterministic', () => {
    expect(hashQuestion('Foo')).toBe(hashQuestion('Foo'));
  });
  it('is 64 hex chars (sha256)', () => {
    expect(hashQuestion('Foo')).toMatch(/^[0-9a-f]{64}$/);
  });
  it('matches normalized-equivalent inputs', () => {
    expect(hashQuestion('Are you 18+?')).toBe(hashQuestion('ARE YOU 18+ ???'));
  });
  it('differs for distinct inputs', () => {
    expect(hashQuestion('Are you 18+?')).not.toBe(hashQuestion('Are you 21+?'));
  });
});
