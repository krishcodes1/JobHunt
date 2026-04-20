import type { AtsJob } from './types';
import type { SearchFilters } from '../db/repositories/searches';

/**
 * Pure, deterministic keyword/regex matcher used by the scheduler after
 * each adapter returns a batch of normalized postings. Stays cheap on purpose —
 * no Claude, no network, no DB. See spec for the exact rule order.
 */
export function matchesFilters(job: AtsJob, filters: SearchFilters, nowSec: number = Math.floor(Date.now() / 1000)): boolean {
  const title = (job.title ?? '').toLowerCase();

  // 1. include_keywords: if non-empty, at least one must appear in the title.
  if (filters.include_keywords.length > 0) {
    const hit = filters.include_keywords.some(k => {
      const needle = k.trim().toLowerCase();
      if (!needle) return false;
      return title.includes(needle);
    });
    if (!hit) return false;
  }

  // 2. exclude_keywords: if any appears in the title, drop.
  for (const k of filters.exclude_keywords) {
    const needle = k.trim().toLowerCase();
    if (!needle) continue;
    if (title.includes(needle)) return false;
  }

  // 3. location filter.
  const loc = (job.location ?? '');
  const locLower = loc.toLowerCase();
  const remoteHit = filters.remote_ok && locLower.includes('remote');
  if (!remoteHit) {
    const pattern = filters.location_regex ?? '';
    if (pattern.length > 0) {
      try {
        const re = new RegExp(pattern, 'i');
        if (!re.test(loc)) return false;
      } catch {
        // Invalid regex: treat as non-matching rather than throwing, so one
        // bad search doesn't nuke the whole run.
        return false;
      }
    }
  }

  // 4. posted_within_days window.
  if (filters.posted_within_days != null && job.posted_at != null) {
    const windowSec = filters.posted_within_days * 86_400;
    if (nowSec - job.posted_at > windowSec) return false;
  }

  return true;
}

export function filterJobs(jobs: AtsJob[], filters: SearchFilters, nowSec?: number): AtsJob[] {
  return jobs.filter(j => matchesFilters(j, filters, nowSec));
}
