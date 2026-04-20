import type { AtsAdapter, AtsJob } from '../types';
import { fetchJson, stripHtml, type FetchJsonOptions } from '../http';

export interface GreenhouseJob {
  id: number | string;
  title: string;
  location?: { name?: string } | null;
  absolute_url: string;
  updated_at?: string;
  content?: string;
}

export interface GreenhouseResponse {
  jobs: GreenhouseJob[];
}

export interface GreenhouseOptions extends FetchJsonOptions {
  baseUrl?: string;
}

function parseDate(s: string | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return Math.floor(t / 1000);
}

/**
 * Map the raw Greenhouse payload onto our normalized `AtsJob` shape. Exported
 * so tests can exercise the transform against recorded fixtures without
 * touching the network.
 */
export function normalizeGreenhouse(resp: GreenhouseResponse): AtsJob[] {
  const out: AtsJob[] = [];
  for (const j of resp.jobs ?? []) {
    if (j == null) continue;
    const id = j.id != null ? String(j.id) : '';
    const title = typeof j.title === 'string' ? j.title.trim() : '';
    const url = typeof j.absolute_url === 'string' ? j.absolute_url : '';
    if (!id || !title || !url) {
      // Required fields missing — skip without killing the batch.
      continue;
    }
    const location = j.location?.name ? String(j.location.name).trim() : '';
    out.push({
      external_id: id,
      title,
      location,
      url,
      posted_at: parseDate(j.updated_at),
      jd_text: j.content ? stripHtml(j.content) : null,
    });
  }
  return out;
}

export class GreenhouseAdapter implements AtsAdapter {
  readonly name = 'greenhouse' as const;
  constructor(private opts: GreenhouseOptions = {}) {}

  async listJobs(companySlug: string): Promise<AtsJob[]> {
    const base = this.opts.baseUrl ?? 'https://boards-api.greenhouse.io/v1/boards';
    const url = `${base}/${encodeURIComponent(companySlug)}/jobs?content=true`;
    const raw = await fetchJson<GreenhouseResponse>(url, this.opts);
    return normalizeGreenhouse(raw);
  }
}
