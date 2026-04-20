import { describe, it, expect, beforeEach } from 'vitest';
import { waitFor, deliver, cancel, _size } from '../../apps/main/src/flows/pause-registry';

describe('pause registry', () => {
  beforeEach(() => {
    // No reset API — cancel anything lingering from prior test runs to be safe
    for (const k of ['login', 'signup', 'code'] as const) cancel(0, k, 'cleanup');
  });

  it('deliver resolves the waiter', async () => {
    const p = waitFor<{ email: string }>(1, 'login');
    expect(_size()).toBe(1);
    expect(deliver(1, 'login', { email: 'x@y' })).toBe(true);
    await expect(p).resolves.toEqual({ email: 'x@y' });
    expect(_size()).toBe(0);
  });

  it('cancel rejects the waiter', async () => {
    const p = waitFor(2, 'code', 60_000);
    expect(cancel(2, 'code', 'user canceled')).toBe(true);
    await expect(p).rejects.toThrow(/user canceled/);
  });

  it('deliver returns false when no waiter is registered', () => {
    expect(deliver(99, 'login', {})).toBe(false);
  });

  it('timeout rejects the waiter', async () => {
    const p = waitFor(3, 'code', 5);
    await expect(p).rejects.toThrow(/timed out/);
    expect(_size()).toBe(0);
  });
});
