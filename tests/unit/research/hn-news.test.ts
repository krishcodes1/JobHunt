import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HnNewsAdapter, filterAndShape } from '../../../apps/main/src/research/hn-news';

const FIXTURES = path.join(__dirname, '../../../fixtures/research');

function fakeFetch(status: number, body: string): typeof fetch {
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

describe('filterAndShape', () => {
  const body = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'hn-openai.json'), 'utf8'));

  it('dedupes, filters to title/story matches, and returns top 3 by points', () => {
    const res = filterAndShape(body.hits, {
      displayName: 'OpenAI',
      sourceUrl: 'https://hn.algolia.com/?query=OpenAI&type=story',
    });
    expect(res).not.toBeNull();
    const d = res!.data;
    // Ask HN: Favorite IDE? (no match anywhere) should be filtered out.
    // Duplicate story_id 100001 should be deduped.
    expect(d.items).toHaveLength(3);
    // Sorted by points desc: 420, 180, 95.
    expect(d.items[0].points).toBe(420);
    expect(d.items[0].title).toContain('OpenAI ships');
    expect(d.items[1].points).toBe(180); // comment-body match on story_text
    expect(d.items[2].points).toBe(95);
    // URL is HN thread URL, not the external submission URL.
    expect(d.items[0].url).toBe('https://news.ycombinator.com/item?id=100001');
    expect(res!.source_url).toContain('OpenAI');
  });

  it('returns null when no hits match', () => {
    const res = filterAndShape([], {
      displayName: 'Nobody',
      sourceUrl: 'https://hn.algolia.com/',
    });
    expect(res).toBeNull();
  });

  it('rejects a hit where the match is only in comment body (no title/story_text)', () => {
    const hits = [{
      objectID: '1', story_id: 1,
      title: 'Something completely unrelated', points: 50,
      created_at: '2026-04-05T00:00:00Z',
      _highlightResult: {
        title: { value: 'Something completely unrelated', matchLevel: 'none' },
      },
    }];
    const res = filterAndShape(hits, { displayName: 'OpenAI', sourceUrl: 'https://x' });
    expect(res).toBeNull();
  });
});

describe('HnNewsAdapter', () => {
  it('reads fixture and returns shaped results', async () => {
    const a = new HnNewsAdapter();
    const body = fs.readFileSync(path.join(FIXTURES, 'hn-openai.json'), 'utf8');
    const res = await a.fetch('OpenAI', { fetchImpl: fakeFetch(200, body) });
    expect(res).not.toBeNull();
    expect(res!.data.items.length).toBe(3);
  });

  it('returns null when the API returns an empty hits array', async () => {
    const a = new HnNewsAdapter();
    const body = fs.readFileSync(path.join(FIXTURES, 'hn-empty.json'), 'utf8');
    const res = await a.fetch('GhostCo', { fetchImpl: fakeFetch(200, body) });
    expect(res).toBeNull();
  });

  it('throws on a 5xx error', async () => {
    const a = new HnNewsAdapter();
    await expect(a.fetch('OpenAI', { fetchImpl: fakeFetch(503, '') }))
      .rejects.toThrow(/503/);
  });
});
