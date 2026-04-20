import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LevelsFyiAdapter, parseLevelsMarkdown, parseMoney, formatMoney } from '../../../apps/main/src/research/levels';

const FIXTURES = path.join(__dirname, '../../../fixtures/research');

function fakeFetch(status: number, body: string): typeof fetch {
  // Cast through unknown because the Response mock is a subset of the DOM type.
  return (async () => {
    const res = {
      ok: status >= 200 && status < 300,
      status,
      async text() { return body; },
      async json() { return JSON.parse(body); },
    };
    return res as unknown as Response;
  }) as unknown as typeof fetch;
}

describe('parseLevelsMarkdown', () => {
  it('extracts median total compensation from fixture', () => {
    const md = fs.readFileSync(path.join(FIXTURES, 'levels-openai.md'), 'utf8');
    const result = parseLevelsMarkdown(md, { slug: 'openai', sourceUrl: 'https://www.levels.fyi/companies/openai/salaries' });
    expect(result).not.toBeNull();
    expect(result!.signal).toBe('salary');
    expect(result!.data.median).toBe(425_000);
    expect(result!.data.range).toEqual([280_000, 640_000]);
    expect(result!.data.currency).toBe('USD');
    expect(result!.data.summary).toContain('280k');
    expect(result!.data.sourceUrl).toContain('openai');
    expect(result!.source_url).toContain('openai');
  });

  it('returns null when the markdown is essentially empty', () => {
    const md = fs.readFileSync(path.join(FIXTURES, 'levels-empty.md'), 'utf8');
    const result = parseLevelsMarkdown(md, { slug: 'foo', sourceUrl: 'https://www.levels.fyi/companies/foo/salaries' });
    expect(result).toBeNull();
  });

  it('returns null on a page with no dollar signs at all', () => {
    const result = parseLevelsMarkdown('Nothing to see here.', { slug: 'x', sourceUrl: 'https://x' });
    expect(result).toBeNull();
  });

  it('tolerates `k` and `K` suffix notation', () => {
    const md = 'Total comp ranges from $180K to $260k.';
    const result = parseLevelsMarkdown(md, { slug: 'foo', sourceUrl: 'https://foo' });
    expect(result?.data.range).toEqual([180_000, 260_000]);
  });

  it('detects non-USD currency from prefix', () => {
    const md = 'Median total compensation: £120,000';
    const result = parseLevelsMarkdown(md, { slug: 'bar', sourceUrl: 'https://bar' });
    expect(result?.data.currency).toBe('GBP');
  });
});

describe('parseMoney', () => {
  it('handles k/m/raw', () => {
    expect(parseMoney('250k')).toBe(250_000);
    expect(parseMoney('1.2m')).toBe(1_200_000);
    expect(parseMoney('500,000')).toBe(500_000);
    expect(parseMoney('42')).toBe(42);
    expect(parseMoney('garbage')).toBeNull();
    expect(parseMoney('')).toBeNull();
  });
});

describe('formatMoney', () => {
  it('rounds to k / M as appropriate', () => {
    expect(formatMoney(420_000, 'USD')).toBe('$420k');
    expect(formatMoney(1_500_000, 'USD')).toBe('$1.5M');
    expect(formatMoney(42, 'USD')).toBe('$42');
    expect(formatMoney(120_000, 'GBP')).toBe('£120k');
  });
});

describe('LevelsFyiAdapter', () => {
  it('returns null on 404', async () => {
    const a = new LevelsFyiAdapter();
    const res = await a.fetch('nonexistent', { fetchImpl: fakeFetch(404, '') });
    expect(res).toBeNull();
  });

  it('throws on non-200/404 error', async () => {
    const a = new LevelsFyiAdapter();
    await expect(a.fetch('x', { fetchImpl: fakeFetch(500, '') })).rejects.toThrow(/Levels\.fyi 500/);
  });

  it('parses fixture markdown through the full fetch path', async () => {
    const md = fs.readFileSync(path.join(FIXTURES, 'levels-openai.md'), 'utf8');
    const a = new LevelsFyiAdapter();
    const res = await a.fetch('openai', { fetchImpl: fakeFetch(200, md) });
    expect(res?.data.median).toBe(425_000);
    expect(res?.source_url).toContain('openai');
  });
});
