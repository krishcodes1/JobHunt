import type { AtsJob } from './types';
import type { Ats } from '../db/repositories/searches';
import { JobsRepo } from '../db/repositories/jobs';
import { SearchMatchesRepo } from '../db/repositories/search-matches';

export interface DedupeContext {
  jobs: JobsRepo;
  matches: SearchMatchesRepo;
  user_id: number;
  search_id: number;
  ats: Ats;
  company_slug: string;
}

export interface DedupeResult {
  /** The `jobs.id` that this posting is linked to (newly created or pre-existing). */
  job_id: number;
  /** True if this run inserted a new `jobs` row for this posting. */
  created_job: boolean;
  /** True if this run inserted a new `search_matches` row for this (search, posting). */
  created_match: boolean;
}

/**
 * Dedupe a single posting against the (ats, company_slug, external_id) key:
 *
 * - If already linked via `search_matches`, reuse the existing `jobs.id`.
 * - Otherwise insert a new `jobs` row (source='search') with title/company/jd_text
 *   populated from the adapter's response.
 *
 * Then insert a `search_matches` row. The UNIQUE constraint makes re-runs of
 * the same search idempotent — `created_match` will be false the second time.
 */
export function upsertMatch(ctx: DedupeContext, job: AtsJob): DedupeResult {
  const key = { ats: ctx.ats, company_slug: ctx.company_slug, external_id: job.external_id };
  const existing = ctx.matches.findExistingJobId(key);
  let job_id: number;
  let created_job = false;

  if (existing != null) {
    job_id = existing;
  } else {
    job_id = ctx.jobs.insertFull({
      user_id: ctx.user_id,
      url: job.url,
      source: 'search',
      title: job.title || null,
      company: ctx.company_slug,
      jd_text: job.jd_text ?? null,
    });
    created_job = true;
  }

  // Detect whether we actually inserted a row; INSERT OR IGNORE silently no-ops
  // on the UNIQUE conflict.
  const before = ctx.matches.countBySearch(ctx.search_id);
  ctx.matches.insert({
    search_id: ctx.search_id,
    ats: ctx.ats,
    company_slug: ctx.company_slug,
    external_id: job.external_id,
    job_id,
  });
  const after = ctx.matches.countBySearch(ctx.search_id);

  return { job_id, created_job, created_match: after > before };
}
