import { describe, it, expect } from 'vitest';
import { fetchJson, RateLimitedError, stripHtml } from '../../../apps/main/src/discovery/http';

describe('discovery http / fetchJson', () => {
  it('resolves JSON on 200', async () => {
    const fake: typeof fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    const out = await fetchJson<{ ok: boolean }>('https://example.com', { fetchImpl: fake });
    expect(out.ok).toBe(true);
  });

  it('throws HttpError on non-429 non-2xx responses', async () => {
    const fake: typeof fetch = async () => new Response('bad', { status: 500 });
    await expect(fetchJson('https://example.com', { fetchImpl: fake })).rejects.toThrow(/500/);
  });

  it('retries once on 429 then succeeds', async () => {
    let calls = 0;
    const fake: typeof fetch = async () => {
      calls++;
      if (calls === 1) return new Response('rl', { status: 429 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const sleeps: number[] = [];
    const out = await fetchJson<{ ok: boolean }>('https://example.com', {
      fetchImpl: fake,
      sleep: async (ms) => { sleeps.push(ms); },
    });
    expect(out.ok).toBe(true);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([2_000]);
  });

  it('throws RateLimitedError after exhausting retries', async () => {
    const fake: typeof fetch = async () => new Response('', { status: 429 });
    await expect(
      fetchJson('https://example.com', { fetchImpl: fake, sleep: async () => {} }),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe('discovery http / stripHtml', () => {
  it('converts basic tags to plain text', () => {
    const out = stripHtml('<p>Hello <strong>world</strong></p><br><ul><li>one</li><li>two</li></ul>');
    expect(out).toContain('Hello world');
    expect(out).toContain('- one');
    expect(out).not.toContain('<');
  });

  it('decodes a handful of common entities', () => {
    expect(stripHtml('A &amp; B')).toBe('A & B');
    expect(stripHtml('A &nbsp; B')).toBe('A   B');
    expect(stripHtml('&quot;hello&quot;')).toBe('"hello"');
  });

  it('returns empty string for empty input', () => {
    expect(stripHtml('')).toBe('');
  });
});
