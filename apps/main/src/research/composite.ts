import type { Database } from 'better-sqlite3';
import { ResearchCacheRepo } from '../db/repositories/research-cache';
import { GithubOrgAdapter } from './github-org';
import { HnNewsAdapter } from './hn-news';
import { LevelsFyiAdapter } from './levels';
import { normalizeCompanySlug, SIGNAL_TTL } from './types';
import type {
  CachedPayload,
  CompanyResearch,
  NewsSignal,
  ResearchAdapter,
  SalarySignal,
  SignalType,
  TechSignal,
} from './types';

/** Per-source timeout, per spec. */
const PER_SOURCE_TIMEOUT_MS = 5_000;

export interface ResearchDeps {
  db: Database;
  /** Overridable for tests — default is the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Overridable for tests — default is `Date.now()`. */
  now?: () => number;
  /**
   * Force adapter re-run, ignoring cache freshness. Used by a "Refresh"
   * affordance in the UI.
   */
  bypassCache?: boolean;
}

/**
 * The public entry point. Given a raw company name, returns the aggregated
 * research payload for the four signal slots. Each slot is independently
 * cached + wrapped in its own timeout so one slow source can never stall
 * the card.
 */
export async function companyResearch(
  rawCompany: string,
  deps: ResearchDeps,
): Promise<CompanyResearch> {
  const slug = normalizeCompanySlug(rawCompany);
  const displayName = rawCompany.trim();

  // Empty / unusable input — nothing to research, but we still return a
  // well-formed shape so the UI can render empty states.
  if (!slug) {
    return {
      slug: '',
      company_name: displayName,
      salary: null,
      tech: null,
      news: null,
      summary: null,
    };
  }

  const cache = new ResearchCacheRepo(deps.db);
  const nowSec = Math.floor((deps.now?.() ?? Date.now()) / 1000);

  // Serve from cache when fresh.
  const fromCache: Partial<Record<SignalType, CachedPayload<unknown>>> = {};
  if (!deps.bypassCache) {
    for (const sig of ['salary', 'tech', 'news'] as const) {
      const row = cache.get(slug, sig);
      if (row && cache.isFresh(row, SIGNAL_TTL[sig], nowSec)) {
        try {
          fromCache[sig] = JSON.parse(row.data_json) as CachedPayload<unknown>;
        } catch {
          // Corrupted cache row — ignore, we'll refetch.
        }
      }
    }
  }

  // Kick off adapters in parallel for the slots not yet filled from cache.
  const adapters: Array<{
    kind: SignalType;
    adapter: ResearchAdapter<unknown>;
    /** HN uses the display name; Levels and GitHub use the slug. */
    key: string;
  }> = [];
  if (!fromCache.salary) adapters.push({ kind: 'salary', adapter: new LevelsFyiAdapter() as ResearchAdapter<unknown>, key: slug });
  if (!fromCache.tech)   adapters.push({ kind: 'tech',   adapter: new GithubOrgAdapter() as ResearchAdapter<unknown>, key: slug });
  if (!fromCache.news)   adapters.push({ kind: 'news',   adapter: new HnNewsAdapter() as ResearchAdapter<unknown>, key: displayName });

  const results = await Promise.all(
    adapters.map((a) => runAdapterWithTimeout(a.adapter, a.key, deps.fetchImpl)),
  );

  // Persist results (including error rows) and merge with cache hits.
  const merged: Record<SignalType, CachedPayload<unknown> | null> = {
    salary: (fromCache.salary ?? null) as CachedPayload<unknown> | null,
    tech:   (fromCache.tech   ?? null) as CachedPayload<unknown> | null,
    news:   (fromCache.news   ?? null) as CachedPayload<unknown> | null,
    summary: null, // v1.5 — deliberately unshipped in v1
  };

  for (let i = 0; i < adapters.length; i++) {
    const spec = adapters[i];
    const outcome = results[i];
    if (!spec || !outcome) continue;
    const kind: SignalType = spec.kind;
    const payload = toCachedPayload(outcome, kind);
    merged[kind] = payload;
    // Write cache (success OR error — both deserve TTL-backed memory).
    try {
      cache.upsert({
        company_slug: slug,
        signal_type: kind,
        data_json: JSON.stringify(payload),
        fetched_at: nowSec,
      });
    } catch (err) {
      // Cache write errors are non-fatal; we'll just refetch next time.
      // eslint-disable-next-line no-console
      console.warn('[research-cache] upsert failed', kind, slug, err);
    }
  }

  return {
    slug,
    company_name: displayName,
    salary: (merged.salary as CachedPayload<SalarySignal> | null) ?? null,
    tech:   (merged.tech   as CachedPayload<TechSignal>   | null) ?? null,
    news:   (merged.news   as CachedPayload<NewsSignal>   | null) ?? null,
    summary: null,
  };
}

type AdapterOutcome =
  | { kind: 'ok'; data: unknown; source_url: string }
  | { kind: 'empty' }
  | { kind: 'error'; error: string };

async function runAdapterWithTimeout(
  adapter: ResearchAdapter<unknown>,
  key: string,
  fetchImpl?: typeof fetch,
): Promise<AdapterOutcome> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PER_SOURCE_TIMEOUT_MS);
  try {
    const res = await adapter.fetch(key, { fetchImpl, signal: ctrl.signal });
    if (res === null) return { kind: 'empty' };
    return { kind: 'ok', data: res.data, source_url: res.source_url };
  } catch (err) {
    const msg =
      err instanceof Error
        ? (ctrl.signal.aborted ? `Timed out after ${PER_SOURCE_TIMEOUT_MS}ms` : err.message)
        : String(err);
    return { kind: 'error', error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function toCachedPayload(
  outcome: AdapterOutcome,
  kind: SignalType,
): CachedPayload<unknown> {
  if (outcome.kind === 'ok') {
    return { ok: true, data: outcome.data, source_url: outcome.source_url };
  }
  if (outcome.kind === 'empty') {
    return { ok: false, error: emptyReason(kind) };
  }
  return { ok: false, error: outcome.error };
}

function emptyReason(kind: SignalType): string {
  switch (kind) {
    case 'salary':  return 'No salary data found on Levels.fyi';
    case 'tech':    return 'No public GitHub organization found';
    case 'news':    return 'No Hacker News threads in the last 90 days';
    case 'summary': return 'No homepage summary available';
  }
}
