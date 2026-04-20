import { describe, it, expect, beforeEach } from 'vitest';
import {
  registerPending, takePending, peekPending, sweepExpired, closeAllPending, _size,
} from '../../apps/main/src/browser/pending';

// A minimal fake Page with a close() that resolves
const fakePage = () => ({ close: async () => undefined } as any);

describe('pending page registry', () => {
  beforeEach(async () => { await closeAllPending(); });

  it('registers, peeks, and takes a pending page', () => {
    registerPending(42, { page: fakePage(), submitSelector: '#submit' });
    expect(_size()).toBe(1);
    expect(peekPending(42)?.submitSelector).toBe('#submit');
    expect(_size()).toBe(1); // peek does not consume

    const taken = takePending(42);
    expect(taken?.submitSelector).toBe('#submit');
    expect(_size()).toBe(0);
    expect(takePending(42)).toBeUndefined();
  });

  it('sweepExpired drops entries older than TTL', () => {
    registerPending(1, { page: fakePage(), submitSelector: null });
    // Mutate createdAt via peek → shortcut: re-register with backdated timestamp
    // is not exposed. Instead fast-forward by setting Date.now offset.
    const origNow = Date.now;
    try {
      // Jump forward past the TTL
      Date.now = () => origNow() + 31 * 60 * 1000;
      const swept = sweepExpired();
      expect(swept).toBe(1);
      expect(_size()).toBe(0);
    } finally {
      Date.now = origNow;
    }
  });

  it('closeAllPending empties the registry', async () => {
    registerPending(1, { page: fakePage(), submitSelector: null });
    registerPending(2, { page: fakePage(), submitSelector: null });
    await closeAllPending();
    expect(_size()).toBe(0);
  });
});
