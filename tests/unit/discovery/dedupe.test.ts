import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../../apps/main/src/db/migrate';
import { JobsRepo } from '../../../apps/main/src/db/repositories/jobs';
import { SearchMatchesRepo } from '../../../apps/main/src/db/repositories/search-matches';
import { SearchesRepo, defaultFilters } from '../../../apps/main/src/db/repositories/searches';
import { upsertMatch } from '../../../apps/main/src/discovery/dedupe';
import type { AtsJob } from '../../../apps/main/src/discovery/types';

function posting(overrides: Partial<AtsJob> = {}): AtsJob {
  return {
    external_id: 'gh-1',
    title: 'Software Engineer',
    location: 'New York, NY',
    url: 'https://boards.greenhouse.io/acme/jobs/1',
    posted_at: 1_745_000_000,
    jd_text: 'JD text',
    ...overrides,
  };
}

describe('discovery dedupe / upsertMatch', () => {
  let db: Database.Database;
  let searchId: number;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')").run();
    searchId = new SearchesRepo(db).insert({
      user_id: 1,
      name: 'NYC SWE',
      filters: { ...defaultFilters(), companies: [{ ats: 'greenhouse', slug: 'acme' }] },
    });
  });

  it('creates a jobs row + search_matches row for a new posting', () => {
    const jobsRepo = new JobsRepo(db);
    const matchesRepo = new SearchMatchesRepo(db);
    const result = upsertMatch(
      { jobs: jobsRepo, matches: matchesRepo, user_id: 1, search_id: searchId, ats: 'greenhouse', company_slug: 'acme' },
      posting(),
    );
    expect(result.created_job).toBe(true);
    expect(result.created_match).toBe(true);
    const job = jobsRepo.getById(result.job_id)!;
    expect(job.source).toBe('search');
    expect(job.title).toBe('Software Engineer');
    expect(job.company).toBe('acme');
    expect(job.jd_text).toBe('JD text');
    expect(matchesRepo.countBySearch(searchId)).toBe(1);
  });

  it('re-running the same posting against the same search is idempotent (no duplicate jobs or matches)', () => {
    const ctx = {
      jobs: new JobsRepo(db), matches: new SearchMatchesRepo(db),
      user_id: 1, search_id: searchId, ats: 'greenhouse' as const, company_slug: 'acme',
    };
    const first = upsertMatch(ctx, posting());
    const second = upsertMatch(ctx, posting());
    expect(second.job_id).toBe(first.job_id);
    expect(second.created_job).toBe(false);
    expect(second.created_match).toBe(false);
    const rowCount = db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number };
    expect(rowCount.n).toBe(1);
    expect(new SearchMatchesRepo(db).countBySearch(searchId)).toBe(1);
  });

  it('two searches that hit the same posting share one jobs.id and each gets its own match row', () => {
    const otherSearchId = new SearchesRepo(db).insert({
      user_id: 1, name: 'Also NYC',
      filters: { ...defaultFilters(), companies: [{ ats: 'greenhouse', slug: 'acme' }] },
    });
    const ctxA = {
      jobs: new JobsRepo(db), matches: new SearchMatchesRepo(db),
      user_id: 1, search_id: searchId, ats: 'greenhouse' as const, company_slug: 'acme',
    };
    const ctxB = { ...ctxA, search_id: otherSearchId };
    const a = upsertMatch(ctxA, posting());
    const b = upsertMatch(ctxB, posting());
    expect(b.job_id).toBe(a.job_id);
    expect(b.created_job).toBe(false);
    expect(b.created_match).toBe(true);
    const jobCount = db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number };
    expect(jobCount.n).toBe(1);
    const mCount = db.prepare('SELECT COUNT(*) AS n FROM search_matches').get() as { n: number };
    expect(mCount.n).toBe(2);
  });

  it('dedupe key is per-ATS: same external_id on different ATS creates two jobs', () => {
    const ctxGh = {
      jobs: new JobsRepo(db), matches: new SearchMatchesRepo(db),
      user_id: 1, search_id: searchId, ats: 'greenhouse' as const, company_slug: 'acme',
    };
    const ctxLv = { ...ctxGh, ats: 'lever' as const };
    upsertMatch(ctxGh, posting({ external_id: 'shared-id' }));
    upsertMatch(ctxLv, posting({ external_id: 'shared-id' }));
    const count = db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number };
    expect(count.n).toBe(2);
  });

  it('dedupe key is per company_slug: same external_id at different companies creates two jobs', () => {
    const ctxA = {
      jobs: new JobsRepo(db), matches: new SearchMatchesRepo(db),
      user_id: 1, search_id: searchId, ats: 'greenhouse' as const, company_slug: 'acme',
    };
    const ctxB = { ...ctxA, company_slug: 'globex' };
    upsertMatch(ctxA, posting({ external_id: 'collision' }));
    upsertMatch(ctxB, posting({ external_id: 'collision' }));
    const count = db.prepare('SELECT COUNT(*) AS n FROM jobs').get() as { n: number };
    expect(count.n).toBe(2);
  });
});
