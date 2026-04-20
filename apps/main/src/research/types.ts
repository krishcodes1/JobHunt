/**
 * Signal types surfaced by the "About this company" card.
 * v1 ships salary / tech / news; summary is reserved for v1.5.
 */
export type SignalType = 'salary' | 'tech' | 'news' | 'summary';

/** TTLs in seconds, per spec. */
export const SIGNAL_TTL: Record<SignalType, number> = {
  salary: 24 * 60 * 60,     // 24h — Levels.fyi
  tech:   7 * 24 * 60 * 60, // 7d  — GitHub org
  news:   6 * 60 * 60,      // 6h  — HN Algolia
  summary: 7 * 24 * 60 * 60,
};

export interface SalarySignal {
  median?: number;
  range?: [number, number];
  currency: string;
  /** Free-text summary line for the subcard. */
  summary: string;
  sourceUrl: string;
}

export interface TechSignal {
  languages: string[];
  frameworks: string[];
  sourceUrl: string;
}

export interface NewsItem {
  title: string;
  url: string;
  points: number;
  /** ISO 8601 date string. */
  date: string;
}

export interface NewsSignal {
  items: NewsItem[];
  sourceUrl: string;
}

/**
 * The shape a ResearchAdapter returns on success. `source_url` is required
 * so every subcard can render a "Source: ..." attribution line — the spec
 * is explicit about this.
 */
export interface AdapterResult<T> {
  signal: SignalType;
  data: T;
  source_url: string;
}

/**
 * Cache row payload shape. We always serialize _something_ so error rows
 * aren't NULL and the cache lookup stays a simple exists-check. The renderer
 * treats `{ error: ... }` as a soft "no data" state.
 */
export type CachedPayload<T> =
  | { ok: true;  data: T;        source_url: string; }
  | { ok: false; error: string;  source_url?: string; };

/**
 * Composite response — one slot per signal, each independently loaded.
 * `null` means "no adapter ran for this slot" (feature-flagged off); a
 * cached error row surfaces as `{ ok: false, error }`.
 */
export interface CompanyResearch {
  slug: string;
  company_name: string;
  salary: CachedPayload<SalarySignal> | null;
  tech:   CachedPayload<TechSignal>   | null;
  news:   CachedPayload<NewsSignal>   | null;
  /** v1.5 — always null in v1. */
  summary: CachedPayload<{ tagline: string }> | null;
}

export interface ResearchAdapter<T> {
  readonly signal: SignalType;
  /** TTL in seconds. */
  readonly ttlSeconds: number;
  /** Returns the adapter result or null when there's genuinely no data. */
  fetch(slug: string, opts?: { fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<AdapterResult<T> | null>;
}

/**
 * Normalize a raw company string ("Stripe, Inc.", "Anthropic PBC") to a
 * stable slug ("stripe", "anthropic"). Rules per spec §"Company slug
 * resolution":
 *   1. Lowercase
 *   2. Strip trailing corporate suffixes (inc / inc. / llc / ltd / corp / pbc / co. / gmbh)
 *   3. Collapse whitespace; replace spaces with `-`
 *   4. Strip punctuation (keeps alphanumerics + hyphens)
 */
export function normalizeCompanySlug(raw: string): string {
  if (!raw) return '';
  let s = raw.toLowerCase().trim();

  // Strip corporate suffixes. Handles trailing "X, inc.", "X inc", "X pbc".
  // Loop because some strings carry several (e.g., "Foo Holdings Inc, LLC").
  const suffixRe = /[\s,]+(inc\.?|llc\.?|ltd\.?|corp\.?|pbc\.?|co\.?|gmbh\.?)$/;
  while (suffixRe.test(s)) s = s.replace(suffixRe, '');

  // Replace any run of whitespace/punctuation (except internal hyphens) with
  // a single `-`. Keep letters, digits, and hyphens.
  s = s.replace(/[^\p{Letter}\p{Number}\-]+/gu, '-');
  s = s.replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s;
}
