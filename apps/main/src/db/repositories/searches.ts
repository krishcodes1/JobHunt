import type { Database } from 'better-sqlite3';

export type Ats = 'greenhouse' | 'lever' | 'ashby';

export interface TargetCompany {
  ats: Ats;
  slug: string;
}

export interface SearchFilters {
  include_keywords: string[];
  exclude_keywords: string[];
  location_regex: string;
  remote_ok: boolean;
  companies: TargetCompany[];
  posted_within_days: number | null;
}

export interface SearchRow {
  id: number;
  user_id: number;
  name: string;
  filters_json: string;
  created_at: number;
  last_run_at: number | null;
}

export interface Search {
  id: number;
  user_id: number;
  name: string;
  filters: SearchFilters;
  created_at: number;
  last_run_at: number | null;
}

export interface NewSearch {
  user_id: number;
  name: string;
  filters: SearchFilters;
}

export function defaultFilters(): SearchFilters {
  return {
    include_keywords: [],
    exclude_keywords: [],
    location_regex: '',
    remote_ok: false,
    companies: [],
    posted_within_days: null,
  };
}

export function normalizeFilters(input: Partial<SearchFilters> | undefined): SearchFilters {
  const def = defaultFilters();
  const raw = input ?? {};
  return {
    include_keywords: Array.isArray(raw.include_keywords) ? raw.include_keywords.map(String) : def.include_keywords,
    exclude_keywords: Array.isArray(raw.exclude_keywords) ? raw.exclude_keywords.map(String) : def.exclude_keywords,
    location_regex: typeof raw.location_regex === 'string' ? raw.location_regex : def.location_regex,
    remote_ok: Boolean(raw.remote_ok ?? def.remote_ok),
    companies: Array.isArray(raw.companies)
      ? raw.companies
          .filter((c): c is TargetCompany =>
            !!c && (c.ats === 'greenhouse' || c.ats === 'lever' || c.ats === 'ashby') && typeof c.slug === 'string' && c.slug.length > 0)
          .map(c => ({ ats: c.ats, slug: c.slug.trim() }))
      : def.companies,
    posted_within_days: raw.posted_within_days == null ? null : Number(raw.posted_within_days),
  };
}

function parseRow(row: SearchRow): Search {
  let parsed: unknown = {};
  try { parsed = JSON.parse(row.filters_json); } catch { parsed = {}; }
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    filters: normalizeFilters(parsed as Partial<SearchFilters>),
    created_at: row.created_at,
    last_run_at: row.last_run_at,
  };
}

export class SearchesRepo {
  constructor(private db: Database) {}

  insert(s: NewSearch): number {
    const info = this.db
      .prepare(`INSERT INTO searches (user_id, name, filters_json) VALUES (?, ?, ?)`)
      .run(s.user_id, s.name, JSON.stringify(normalizeFilters(s.filters)));
    return Number(info.lastInsertRowid);
  }

  getById(id: number): Search | undefined {
    const row = this.db.prepare('SELECT * FROM searches WHERE id = ?').get(id) as SearchRow | undefined;
    return row ? parseRow(row) : undefined;
  }

  listByUser(user_id: number): Search[] {
    const rows = this.db
      .prepare('SELECT * FROM searches WHERE user_id = ? ORDER BY created_at DESC')
      .all(user_id) as SearchRow[];
    return rows.map(parseRow);
  }

  update(id: number, patch: { name?: string; filters?: SearchFilters }): void {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.name !== undefined) { sets.push('name = ?'); vals.push(patch.name); }
    if (patch.filters !== undefined) { sets.push('filters_json = ?'); vals.push(JSON.stringify(normalizeFilters(patch.filters))); }
    if (!sets.length) return;
    this.db.prepare(`UPDATE searches SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  markRun(id: number, ts: number): void {
    this.db.prepare('UPDATE searches SET last_run_at = ? WHERE id = ?').run(ts, id);
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM searches WHERE id = ?').run(id);
  }
}
