import type { AdapterResult, ResearchAdapter, SalarySignal } from './types';
import { SIGNAL_TTL } from './types';

/**
 * Levels.fyi salary adapter. Hits the LLM-friendly markdown endpoint per
 * their own docs:
 *   https://www.levels.fyi/companies/<slug>/salaries.md
 *
 * We intentionally don't bring in a markdown parser — the page is simple,
 * and we only care about coarse totals + a link back. The rest renders in
 * the modal as raw markdown.
 */
export class LevelsFyiAdapter implements ResearchAdapter<SalarySignal> {
  readonly signal = 'salary' as const;
  readonly ttlSeconds = SIGNAL_TTL.salary;

  async fetch(
    slug: string,
    opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
  ): Promise<AdapterResult<SalarySignal> | null> {
    const f = opts.fetchImpl ?? fetch;
    const url = `https://www.levels.fyi/companies/${encodeURIComponent(slug)}/salaries.md`;
    const pageUrl = `https://www.levels.fyi/companies/${encodeURIComponent(slug)}/salaries`;

    const res = await f(url, {
      signal: opts.signal,
      headers: {
        // Levels.fyi documents the `.md` endpoints as a stable LLM-facing
        // surface. Announce ourselves honestly — no User-Agent spoofing.
        'accept': 'text/markdown,text/plain;q=0.9,*/*;q=0.5',
        'user-agent': 'JobHunt/1.0 (research adapter; +https://github.com/jobhunt)',
      },
    });

    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Levels.fyi ${res.status}`);
    const md = await res.text();
    return parseLevelsMarkdown(md, { slug, sourceUrl: pageUrl });
  }
}

/**
 * Parse the Levels salaries.md payload. We surface the first numeric total
 * range we can find — the markdown usually leads with a summary line like
 * `Median total compensation: $250,000` or `$180,000 - $260,000`. If we
 * can't extract anything useful we return null (the card shows "no data").
 */
export function parseLevelsMarkdown(
  md: string,
  ctx: { slug: string; sourceUrl: string },
): AdapterResult<SalarySignal> | null {
  if (!md || md.trim().length < 10) return null;

  // Normalize currency mentions. We default to USD; Levels markdown uses
  // plain `$` for USD and ISO prefixes for others (e.g., `CA$`, `£`).
  const currency = detectCurrency(md);

  // Try a few recognizable patterns, in priority order.
  const range = pickRange(md);
  const median = pickMedian(md);

  if (!range && !median) {
    // Some companies only have a single data point or a link-out. If the
    // page mentions a numeric compensation anywhere we still surface that;
    // otherwise it's a genuine empty.
    const solo = firstDollar(md);
    if (!solo) return null;
    return {
      signal: 'salary',
      data: {
        median: solo,
        currency,
        summary: `${formatMoney(solo, currency)} reported`,
        sourceUrl: ctx.sourceUrl,
      },
      source_url: ctx.sourceUrl,
    };
  }

  const summary = buildSummary({ median, range, currency });
  return {
    signal: 'salary',
    data: { median, range, currency, summary, sourceUrl: ctx.sourceUrl },
    source_url: ctx.sourceUrl,
  };
}

/** The currency glyphs we recognize. Keep in sync with detectCurrency. */
const CUR = '[$£€]|CA\\$|A\\$';

function pickRange(md: string): [number, number] | undefined {
  // `$180,000 - $260,000` or `£180K–£260K` or `$180k to $260k`.
  const re = new RegExp(`(?:${CUR})\\s*([\\d.,kKmM]+)\\s*(?:[-–—]|to)\\s*(?:${CUR})\\s*([\\d.,kKmM]+)`);
  const m = md.match(re);
  if (!m || !m[1] || !m[2]) return undefined;
  const lo = parseMoney(m[1]);
  const hi = parseMoney(m[2]);
  if (lo == null || hi == null) return undefined;
  if (hi < lo) return [hi, lo];
  return [lo, hi];
}

function pickMedian(md: string): number | undefined {
  // `Median total compensation: $250,000` (with some flex on wording).
  const re = new RegExp(`median[^$£€]{0,60}(?:${CUR})\\s*([\\d.,kKmM]+)`, 'i');
  const m = md.match(re);
  if (!m || !m[1]) return undefined;
  return parseMoney(m[1]) ?? undefined;
}

function firstDollar(md: string): number | undefined {
  const re = new RegExp(`(?:${CUR})\\s*([\\d.,kKmM]+)`);
  const m = md.match(re);
  if (!m || !m[1]) return undefined;
  return parseMoney(m[1]) ?? undefined;
}

export function parseMoney(raw: string): number | null {
  if (!raw) return null;
  let s = raw.trim().toLowerCase().replace(/,/g, '');
  // Drop trailing punctuation that the greedy Levels range regex may have
  // swept up (`$260k.` → `260k`). We only strip trailing non-(digit|letter).
  s = s.replace(/[^0-9a-z]+$/g, '');
  // Also drop a trailing `.` that isn't part of a decimal — i.e., if the
  // last `.` isn't followed by digits in the original, treat it as junk.
  s = s.replace(/\.(?!\d)/g, '');
  // `250k` → 250000, `1.2m` → 1_200_000, `250000` → 250000.
  const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === 'k') return Math.round(n * 1_000);
  if (m[2] === 'm') return Math.round(n * 1_000_000);
  return Math.round(n);
}

function detectCurrency(md: string): string {
  if (/CA\$/.test(md)) return 'CAD';
  if (/£/.test(md)) return 'GBP';
  if (/€/.test(md)) return 'EUR';
  if (/A\$/.test(md)) return 'AUD';
  return 'USD';
}

export function formatMoney(n: number, currency: string): string {
  if (n >= 1_000_000) return `${currencyPrefix(currency)}${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `${currencyPrefix(currency)}${Math.round(n / 1_000)}k`;
  return `${currencyPrefix(currency)}${n}`;
}

function currencyPrefix(c: string): string {
  switch (c) {
    case 'USD': return '$';
    case 'CAD': return 'CA$';
    case 'GBP': return '£';
    case 'EUR': return '€';
    case 'AUD': return 'A$';
    default: return `${c} `;
  }
}

function buildSummary(opts: {
  median?: number;
  range?: [number, number];
  currency: string;
}): string {
  if (opts.range) {
    return `${formatMoney(opts.range[0], opts.currency)}–${formatMoney(opts.range[1], opts.currency)} total comp`;
  }
  if (opts.median !== undefined) {
    return `${formatMoney(opts.median, opts.currency)} median total comp`;
  }
  return 'Salary data available';
}
