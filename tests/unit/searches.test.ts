import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runMigrations } from '../../apps/main/src/db/migrate';
import {
  SearchesRepo,
  defaultFilters,
  normalizeFilters,
} from '../../apps/main/src/db/repositories/searches';
import { SearchMatchesRepo } from '../../apps/main/src/db/repositories/search-matches';
import { JobsRepo } from '../../apps/main/src/db/repositories/jobs';
import {
  runSearch,
  __resetCooldowns,
} from '../../apps/main/src/discovery/scheduler';
import type { AtsAdapter, AtsJob } from '../../apps/main/src/discovery/types';
import { normalizeGreenhouse } from '../../apps/main/src/discovery/adapters/greenhouse';
import { normalizeLever } from '../../apps/main/src/discovery/adapters/lever';

const gh = normalizeGreenhouse(JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/greenhouse-sample.json'), 'utf8')));
const lv = normalizeLever(JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/lever-sample.json'), 'utf8')));

function fakeAdapter(name: 'greenhouse' | 'lever' | 'ashby', jobs: AtsJob[]): AtsAdapter {
  return {
    name,
    async listJobs(_slug: string) { return jobs; },
  };
}

function failingAdapter(name: 'greenhouse' | 'lever' | 'ashby'): AtsAdapter {
  return {
    name,
    async listJobs(_slug: string) { throw new Error('boom'); },
  };
}

describe('searches repo + run-search orchestrator (wiring)', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')").run();
    __resetCooldowns();
  });

  it('normalizeFilters fills defaults and drops malformed companies', () => {
    const out = normalizeFilters({
      include_keywords: ['swe'],
      companies: [
        { ats: 'greenhouse', slug: 'acme' },
        // @ts-expect-error — checking runtime guard
        { ats: 'bogus', slug: 'x' },
        // @ts-expect-error — checking runtime guard
        { ats: 'lever', slug: '' },
      ],
    } as any);
    expect(out.companies).toEqual([{ ats: 'greenhouse', slug: 'acme' }]);
    expect(out.exclude_keywords).toEqual([]);
    expect(out.remote_ok).toBe(false);
    expect(out.posted_within_days).toBeNull();
  });

  it('SearchesRepo round-trips filter JSON through storage', () => {
    const repo = new SearchesRepo(db);
    const id = repo.insert({
      user_id: 1,
      name: 'NYC SWE',
      filters: {
        ...defaultFilters(),
        include_keywords: ['engineer'],
        location_regex: 'New York|NYC',
        remote_ok: true,
        companies: [{ ats: 'greenhouse', slug: 'acme' }, { ats: 'lever', slug: 'acme' }],
      },
    });
    const s = repo.getById(id)!;
    expect(s.name).toBe('NYC SWE');
    expect(s.filters.include_keywords).toEqual(['engineer']);
    expect(s.filters.location_regex).toBe('New York|NYC');
    expect(s.filters.remote_ok).toBe(true);
    expect(s.filters.companies).toHaveLength(2);
  });

  it('runSearch fans out one adapter call per company and persists matches', async () => {
    const repo = new SearchesRepo(db);
    const id = repo.insert({
      user_id: 1,
      name: 'NYC SWE',
      filters: {
        ...defaultFilters(),
        include_keywords: ['engineer'],
        companies: [
          { ats: 'greenhouse', slug: 'acme' },
          { ats: 'lever', slug: 'acme' },
        ],
      },
    });
    const summary = await runSearch(db, id, {
      user_id: 1,
      adapters: {
        greenhouse: fakeAdapter('greenhouse', gh),
        lever: fakeAdapter('lever', lv),
        ashby: fakeAdapter('ashby', []),
      },
      cooldownSec: 0,
      now: () => 1_745_000_000,
    });
    expect(summary.new_matches).toBeGreaterThan(0);
    expect(summary.total_matched).toBeGreaterThan(0);
    expect(summary.failures).toEqual([]);
    // Each matched posting should yield a jobs row with source='search'.
    const jobs = new JobsRepo(db).listByUser(1);
    expect(jobs.every(j => j.source === 'search')).toBe(true);
    // Re-running with the same fixtures must be idempotent.
    __resetCooldowns();
    const second = await runSearch(db, id, {
      user_id: 1,
      adapters: {
        greenhouse: fakeAdapter('greenhouse', gh),
        lever: fakeAdapter('lever', lv),
        ashby: fakeAdapter('ashby', []),
      },
      cooldownSec: 0,
      now: () => 1_745_100_000,
    });
    expect(second.new_matches).toBe(0);
    const jobsAfter = new JobsRepo(db).listByUser(1);
    expect(jobsAfter.length).toBe(jobs.length);
  });

  it('runSearch records per-company failures without aborting the batch', async () => {
    const repo = new SearchesRepo(db);
    const id = repo.insert({
      user_id: 1,
      name: 'Mixed',
      filters: {
        ...defaultFilters(),
        companies: [
          { ats: 'greenhouse', slug: 'acme' },
          { ats: 'lever', slug: 'broken' },
        ],
      },
    });
    const summary = await runSearch(db, id, {
      user_id: 1,
      adapters: {
        greenhouse: fakeAdapter('greenhouse', gh),
        lever: failingAdapter('lever'),
        ashby: fakeAdapter('ashby', []),
      },
      cooldownSec: 0,
      now: () => 1_745_000_000,
    });
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].ats).toBe('lever');
    expect(summary.failures[0].company).toBe('broken');
    expect(summary.new_matches).toBeGreaterThan(0);
  });

  it('runSearch enforces per-company cool-down across invocations', async () => {
    const repo = new SearchesRepo(db);
    const id = repo.insert({
      user_id: 1,
      name: 'Cool-down',
      filters: { ...defaultFilters(), companies: [{ ats: 'greenhouse', slug: 'acme' }] },
    });
    __resetCooldowns();
    // First run: should fetch.
    const first = await runSearch(db, id, {
      user_id: 1,
      adapters: { greenhouse: fakeAdapter('greenhouse', gh), lever: fakeAdapter('lever', []), ashby: fakeAdapter('ashby', []) },
      cooldownSec: 600,
      now: () => 1_745_000_000,
    });
    expect(first.failures).toHaveLength(0);
    // Second run only 60s later — must be gated by cool-down.
    const second = await runSearch(db, id, {
      user_id: 1,
      adapters: { greenhouse: fakeAdapter('greenhouse', gh), lever: fakeAdapter('lever', []), ashby: fakeAdapter('ashby', []) },
      cooldownSec: 600,
      now: () => 1_745_000_060,
    });
    expect(second.failures).toHaveLength(1);
    expect(second.failures[0].reason).toMatch(/cool-down/);
    expect(second.new_matches).toBe(0);
  });

  it('marks last_run_at on the search row', async () => {
    const repo = new SearchesRepo(db);
    const id = repo.insert({
      user_id: 1, name: 'Marks',
      filters: { ...defaultFilters(), companies: [{ ats: 'greenhouse', slug: 'acme' }] },
    });
    __resetCooldowns();
    await runSearch(db, id, {
      user_id: 1,
      adapters: { greenhouse: fakeAdapter('greenhouse', []), lever: fakeAdapter('lever', []), ashby: fakeAdapter('ashby', []) },
      cooldownSec: 0,
      now: () => 1_745_555_555,
    });
    const s = repo.getById(id)!;
    expect(s.last_run_at).toBe(1_745_555_555);
  });

  it('delete cascades match rows but leaves jobs intact', async () => {
    const repo = new SearchesRepo(db);
    const matchesRepo = new SearchMatchesRepo(db);
    const id = repo.insert({
      user_id: 1, name: 'Delete me',
      filters: { ...defaultFilters(), companies: [{ ats: 'greenhouse', slug: 'acme' }] },
    });
    __resetCooldowns();
    await runSearch(db, id, {
      user_id: 1,
      adapters: { greenhouse: fakeAdapter('greenhouse', gh), lever: fakeAdapter('lever', []), ashby: fakeAdapter('ashby', []) },
      cooldownSec: 0,
      now: () => 1_745_000_000,
    });
    const matchCountBefore = matchesRepo.countBySearch(id);
    expect(matchCountBefore).toBeGreaterThan(0);
    const jobsBefore = new JobsRepo(db).listByUser(1).length;

    repo.delete(id);

    expect(matchesRepo.countBySearch(id)).toBe(0);
    expect(new JobsRepo(db).listByUser(1).length).toBe(jobsBefore);
  });
});
