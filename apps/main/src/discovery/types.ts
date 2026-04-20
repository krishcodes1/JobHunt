import type { Ats } from '../db/repositories/searches';

/**
 * Normalized job shape returned by every ATS adapter. All downstream matching
 * and dedupe runs on this, not on the raw provider JSON.
 */
export interface AtsJob {
  external_id: string;        // stable per posting per ATS
  title: string;
  location: string;           // adapter's best-effort "City, State" / "Remote" / ""
  url: string;                // public apply URL
  posted_at: number | null;   // unix seconds, or null if the ATS doesn't expose it
  jd_text: string | null;     // optional; null if the adapter doesn't fetch it
}

export interface AtsAdapter {
  readonly name: Ats;
  listJobs(companySlug: string): Promise<AtsJob[]>;
}

/**
 * Shared User-Agent for all outbound ATS requests. Identifying ourselves is
 * basic hygiene and gives operators a contact path before blocking.
 */
export const USER_AGENT = 'JobHunt/1.0 (+https://github.com/krishcodes1/jobhunt)';
