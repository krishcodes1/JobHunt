import type { AdapterResult, NewsItem, NewsSignal, ResearchAdapter } from './types';
import { SIGNAL_TTL } from './types';

/**
 * Hacker News adapter. Queries the Algolia public search API (no key
 * required) for story-kind hits mentioning the company in the title or
 * story body in the last 90 days, deduplicated by story_id and sorted by
 * HN points.
 */
export class HnNewsAdapter implements ResearchAdapter<NewsSignal> {
  readonly signal = 'news' as const;
  readonly ttlSeconds = SIGNAL_TTL.news;

  /**
   * Takes a display name (e.g., "Stripe"), not a slug. HN's index is
   * keyed on the free-text title / story body, so we want the human form.
   */
  async fetch(
    displayName: string,
    opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: number } = {},
  ): Promise<AdapterResult<NewsSignal> | null> {
    const f = opts.fetchImpl ?? fetch;
    const now = opts.now ?? Math.floor(Date.now() / 1000);
    const ninetyDaysAgo = now - 90 * 24 * 60 * 60;

    const query = encodeURIComponent(displayName);
    const numericFilters = encodeURIComponent(`created_at_i>${ninetyDaysAgo}`);
    const url = `https://hn.algolia.com/api/v1/search?query=${query}&tags=story&numericFilters=${numericFilters}&hitsPerPage=20`;
    const sourceUrl = `https://hn.algolia.com/?dateRange=pastYear&query=${query}&type=story`;

    const res = await f(url, {
      signal: opts.signal,
      headers: {
        'accept': 'application/json',
        'user-agent': 'JobHunt/1.0 (research adapter; +https://github.com/jobhunt)',
      },
    });
    if (!res.ok) throw new Error(`HN Algolia ${res.status}`);
    const body = (await res.json()) as {
      hits: HnHit[];
    };

    return filterAndShape(body.hits ?? [], { displayName, sourceUrl });
  }
}

interface HnHit {
  story_id?: number | null;
  objectID: string;
  title?: string | null;
  story_text?: string | null;
  url?: string | null;
  points?: number | null;
  created_at?: string | null;
  _highlightResult?: {
    title?: { value: string; matchLevel?: string } | null;
    story_text?: { value: string; matchLevel?: string } | null;
  } | null;
}

export function filterAndShape(
  hits: HnHit[],
  ctx: { displayName: string; sourceUrl: string },
): AdapterResult<NewsSignal> | null {
  const nameLower = ctx.displayName.toLowerCase();
  const seen = new Set<string | number>();
  const accepted: NewsItem[] = [];

  for (const hit of hits) {
    // Require a match in title OR story_text — skip comment-body-only hits
    // because those are usually unrelated noise where the company name
    // appears in a comment, not the thread topic.
    const matchInTitle =
      (hit._highlightResult?.title?.matchLevel && hit._highlightResult.title.matchLevel !== 'none') ||
      (hit.title ?? '').toLowerCase().includes(nameLower);
    const matchInStory =
      (hit._highlightResult?.story_text?.matchLevel && hit._highlightResult.story_text.matchLevel !== 'none') ||
      (hit.story_text ?? '').toLowerCase().includes(nameLower);
    if (!matchInTitle && !matchInStory) continue;

    const id = hit.story_id ?? hit.objectID;
    if (seen.has(id)) continue;
    seen.add(id);

    accepted.push({
      title: hit.title ?? '(untitled)',
      url: `https://news.ycombinator.com/item?id=${hit.story_id ?? hit.objectID}`,
      points: hit.points ?? 0,
      date: hit.created_at ?? '',
    });
  }

  if (accepted.length === 0) return null;
  accepted.sort((a, b) => b.points - a.points);
  const top = accepted.slice(0, 3);
  return {
    signal: 'news',
    data: { items: top, sourceUrl: ctx.sourceUrl },
    source_url: ctx.sourceUrl,
  };
}
