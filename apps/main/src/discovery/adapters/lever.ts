import type { AtsAdapter, AtsJob } from '../types';
import { fetchJson, type FetchJsonOptions } from '../http';

export interface LeverJob {
  id: string;
  text: string;
  categories?: {
    location?: string;
    team?: string;
    commitment?: string;
  };
  hostedUrl?: string;
  applyUrl?: string;
  createdAt?: number;
  descriptionPlain?: string;
  description?: string;
}

export interface LeverOptions extends FetchJsonOptions {
  baseUrl?: string;
}

/**
 * Normalize a Lever `/v0/postings/<slug>?mode=json` response. Lever returns
 * `createdAt` as a millisecond epoch; we convert to seconds.
 */
export function normalizeLever(resp: LeverJob[]): AtsJob[] {
  const out: AtsJob[] = [];
  for (const j of resp ?? []) {
    if (j == null) continue;
    const id = typeof j.id === 'string' ? j.id : '';
    const title = typeof j.text === 'string' ? j.text.trim() : '';
    const url = j.hostedUrl ?? j.applyUrl ?? '';
    if (!id || !title || !url) continue;
    const loc = j.categories?.location ? String(j.categories.location).trim() : '';
    const commitment = j.categories?.commitment ? ` (${String(j.categories.commitment).trim()})` : '';
    const location = loc ? `${loc}${commitment}` : commitment.trim();
    const posted_at = typeof j.createdAt === 'number' ? Math.floor(j.createdAt / 1000) : null;
    const jd_text = j.descriptionPlain ?? null;
    out.push({
      external_id: id,
      title,
      location: location || loc,
      url,
      posted_at,
      jd_text: jd_text && jd_text.length > 0 ? jd_text : null,
    });
  }
  return out;
}

export class LeverAdapter implements AtsAdapter {
  readonly name = 'lever' as const;
  constructor(private opts: LeverOptions = {}) {}

  async listJobs(companySlug: string): Promise<AtsJob[]> {
    const base = this.opts.baseUrl ?? 'https://api.lever.co/v0/postings';
    const url = `${base}/${encodeURIComponent(companySlug)}?mode=json`;
    const raw = await fetchJson<LeverJob[]>(url, this.opts);
    return normalizeLever(raw);
  }
}
