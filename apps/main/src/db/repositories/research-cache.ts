import type { Database } from 'better-sqlite3';

/**
 * One cache row per (company_slug, signal_type) pair. `data_json` carries
 * either the serialized signal payload OR a synthetic `{ error: "..." }`
 * object when the fetch failed — we keep error rows so a thundering wave
 * of Job Detail opens doesn't re-hammer Levels.fyi every second. Error
 * rows expire on the same TTL as successful ones; after the TTL we retry.
 */
export interface ResearchCacheRow {
  id: number;
  company_slug: string;
  signal_type: string;
  data_json: string;
  fetched_at: number;
}

export class ResearchCacheRepo {
  constructor(private db: Database) {}

  /**
   * Read a row if it exists. Freshness check is left to the caller (the
   * composite orchestrator knows the TTL per signal type).
   */
  get(company_slug: string, signal_type: string): ResearchCacheRow | undefined {
    return this.db
      .prepare(`SELECT * FROM company_research_cache WHERE company_slug = ? AND signal_type = ?`)
      .get(company_slug, signal_type) as ResearchCacheRow | undefined;
  }

  /**
   * Upsert a cache row. `fetched_at` is set server-side using the passed
   * timestamp (so tests can pin it) or `now` by default.
   */
  upsert(args: {
    company_slug: string;
    signal_type: string;
    data_json: string;
    fetched_at?: number;
  }): void {
    const fetched = args.fetched_at ?? Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO company_research_cache (company_slug, signal_type, data_json, fetched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(company_slug, signal_type) DO UPDATE SET
           data_json = excluded.data_json,
           fetched_at = excluded.fetched_at`,
      )
      .run(args.company_slug, args.signal_type, args.data_json, fetched);
  }

  /** Deletes a single signal row (or all rows for a company when `signal_type` is absent). */
  invalidate(company_slug: string, signal_type?: string): void {
    if (signal_type) {
      this.db
        .prepare(`DELETE FROM company_research_cache WHERE company_slug = ? AND signal_type = ?`)
        .run(company_slug, signal_type);
    } else {
      this.db
        .prepare(`DELETE FROM company_research_cache WHERE company_slug = ?`)
        .run(company_slug);
    }
  }

  /** Returns true when the row is present AND fresh vs. the given TTL. */
  isFresh(row: ResearchCacheRow | undefined, ttlSeconds: number, now?: number): boolean {
    if (!row) return false;
    const t = now ?? Math.floor(Date.now() / 1000);
    return t - row.fetched_at < ttlSeconds;
  }
}
