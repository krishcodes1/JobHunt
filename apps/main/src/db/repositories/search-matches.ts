import type { Database } from 'better-sqlite3';
import type { Ats } from './searches';

export interface SearchMatch {
  id: number;
  search_id: number;
  ats: Ats;
  company_slug: string;
  external_id: string;
  job_id: number;
  matched_at: number;
}

export interface NewSearchMatch {
  search_id: number;
  ats: Ats;
  company_slug: string;
  external_id: string;
  job_id: number;
}

export interface DedupeKey {
  ats: Ats;
  company_slug: string;
  external_id: string;
}

export class SearchMatchesRepo {
  constructor(private db: Database) {}

  /**
   * Look up an existing `jobs.id` for a posting identified by (ats, company_slug, external_id).
   * Returns the first match across any search, or undefined if unseen.
   */
  findExistingJobId(key: DedupeKey): number | undefined {
    const row = this.db
      .prepare(
        `SELECT job_id FROM search_matches
         WHERE ats = ? AND company_slug = ? AND external_id = ?
         LIMIT 1`,
      )
      .get(key.ats, key.company_slug, key.external_id) as { job_id: number } | undefined;
    return row?.job_id;
  }

  /**
   * Insert a match link. Idempotent: `(search_id, ats, company_slug, external_id)` is UNIQUE,
   * so re-running the same search against unchanged postings is a no-op.
   */
  insert(m: NewSearchMatch): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO search_matches
           (search_id, ats, company_slug, external_id, job_id)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(m.search_id, m.ats, m.company_slug, m.external_id, m.job_id);
  }

  listBySearch(search_id: number): SearchMatch[] {
    return this.db
      .prepare('SELECT * FROM search_matches WHERE search_id = ? ORDER BY matched_at DESC')
      .all(search_id) as SearchMatch[];
  }

  countBySearch(search_id: number): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n FROM search_matches WHERE search_id = ?')
      .get(search_id) as { n: number };
    return r.n;
  }

  /**
   * Matches added to the given search after `since` (seconds). Used for "new since last run".
   */
  countNewSince(search_id: number, since: number): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n FROM search_matches WHERE search_id = ? AND matched_at > ?')
      .get(search_id, since) as { n: number };
    return r.n;
  }
}
