import type { Database } from 'better-sqlite3';
import type { AtsAdapter } from './types';
import type { Ats, SearchFilters, TargetCompany } from '../db/repositories/searches';
import { SearchesRepo } from '../db/repositories/searches';
import { SearchMatchesRepo } from '../db/repositories/search-matches';
import { JobsRepo } from '../db/repositories/jobs';
import { filterJobs } from './matcher';
import { upsertMatch } from './dedupe';
import { GreenhouseAdapter } from './adapters/greenhouse';
import { LeverAdapter } from './adapters/lever';
import { AshbyAdapter } from './adapters/ashby';

export interface CompanyFailure {
  ats: Ats;
  company: string;
  reason: string;
}

export interface RunSummary {
  new_matches: number;
  total_fetched: number;
  total_matched: number;
  failures: CompanyFailure[];
}

export interface RunOptions {
  /** User id the search belongs to. v1 is single-user (always 1). */
  user_id: number;
  /** Override adapters for tests. Defaults to the real Greenhouse/Lever/Ashby adapters. */
  adapters?: Partial<Record<Ats, AtsAdapter>>;
  /** Max in-flight HTTP calls. Defaults to 4 per spec. */
  concurrency?: number;
  /**
   * Per-(ats, slug) cool-down in seconds. The scheduler refuses to fetch the
   * same company more than once per `cooldownSec`. Defaults to 600 (10 min).
   * Set to 0 to disable (used in tests).
   */
  cooldownSec?: number;
  /** Current-time source (seconds). DI'd for tests. */
  now?: () => number;
}

// Module-scoped cool-down map: lastFetched[ats|slug] = unix seconds.
const lastFetched: Map<string, number> = new Map();

function cooldownKey(ats: Ats, slug: string): string { return `${ats}|${slug}`; }

/**
 * Exposed for tests — resets the global cool-down state.
 */
export function __resetCooldowns(): void { lastFetched.clear(); }

function defaultAdapters(): Record<Ats, AtsAdapter> {
  return {
    greenhouse: new GreenhouseAdapter(),
    lever: new LeverAdapter(),
    ashby: new AshbyAdapter(),
  };
}

/**
 * Run one company's fetch → match → dedupe pipeline. Swallows adapter errors
 * and returns a failure entry instead; the caller aggregates per-search.
 */
async function runCompany(
  db: Database,
  search_id: number,
  user_id: number,
  target: TargetCompany,
  adapter: AtsAdapter | undefined,
  filters: SearchFilters,
  nowSec: number,
): Promise<{ fetched: number; matched: number; newMatches: number; failure?: CompanyFailure }> {
  if (!adapter) {
    return {
      fetched: 0, matched: 0, newMatches: 0,
      failure: { ats: target.ats, company: target.slug, reason: `no adapter for ats=${target.ats}` },
    };
  }

  let raw;
  try {
    raw = await adapter.listJobs(target.slug);
  } catch (err: any) {
    return {
      fetched: 0, matched: 0, newMatches: 0,
      failure: {
        ats: target.ats, company: target.slug,
        reason: err?.name === 'RateLimitedError' ? 'rate_limited' : String(err?.message ?? err),
      },
    };
  }

  const matched = filterJobs(raw, filters, nowSec);
  let newMatches = 0;
  const jobsRepo = new JobsRepo(db);
  const matchesRepo = new SearchMatchesRepo(db);
  for (const mj of matched) {
    const r = upsertMatch(
      { jobs: jobsRepo, matches: matchesRepo, user_id, search_id, ats: target.ats, company_slug: target.slug },
      mj,
    );
    if (r.created_match) newMatches++;
  }
  return { fetched: raw.length, matched: matched.length, newMatches };
}

/**
 * Main orchestrator behind the `search:run` IPC. Fans out one fetch per
 * target company, enforces a 4-concurrent cap and a per-company cool-down,
 * persists new matches, and returns a summary the UI can render.
 */
export async function runSearch(
  db: Database,
  search_id: number,
  opts: RunOptions,
): Promise<RunSummary> {
  const searchesRepo = new SearchesRepo(db);
  const search = searchesRepo.getById(search_id);
  if (!search) throw new Error(`search ${search_id} not found`);

  const adapters: Record<Ats, AtsAdapter | undefined> = { ...defaultAdapters(), ...opts.adapters };
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const cooldown = opts.cooldownSec ?? 600;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const nowSec = now();

  const failures: CompanyFailure[] = [];
  let totalFetched = 0;
  let totalMatched = 0;
  let totalNew = 0;

  const queue: TargetCompany[] = search.filters.companies.slice();

  // Apply per-company cool-down.
  const runnable: TargetCompany[] = [];
  for (const c of queue) {
    const key = cooldownKey(c.ats, c.slug);
    const last = lastFetched.get(key) ?? 0;
    if (cooldown > 0 && nowSec - last < cooldown) {
      failures.push({ ats: c.ats, company: c.slug, reason: `cool-down (${cooldown - (nowSec - last)}s left)` });
      continue;
    }
    runnable.push(c);
  }

  // Simple semaphore: start up to `concurrency` workers that pull from the queue.
  const work = [...runnable];
  const searchId = search.id;
  const searchFilters = search.filters;
  async function worker(): Promise<void> {
    while (work.length > 0) {
      const target = work.shift();
      if (!target) return;
      lastFetched.set(cooldownKey(target.ats, target.slug), nowSec);
      const res = await runCompany(db, searchId, opts.user_id, target, adapters[target.ats], searchFilters, nowSec);
      totalFetched += res.fetched;
      totalMatched += res.matched;
      totalNew += res.newMatches;
      if (res.failure) failures.push(res.failure);
    }
  }

  const workers: Promise<void>[] = [];
  for (let i = 0; i < Math.min(concurrency, work.length); i++) workers.push(worker());
  await Promise.all(workers);

  searchesRepo.markRun(search.id, nowSec);

  return { new_matches: totalNew, total_fetched: totalFetched, total_matched: totalMatched, failures };
}
