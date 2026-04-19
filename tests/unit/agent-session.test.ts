import { describe, it, expect } from 'vitest';
import { FakeAgentSession } from '../../apps/main/src/agent/session';

describe('FakeAgentSession', () => {
  it('returns scripted text', async () => {
    const s = new FakeAgentSession('hello world');
    const out = await s.run([], []);
    expect(out).toBe('hello world');
  });
});
