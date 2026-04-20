import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  GreenhouseAdapter,
  normalizeGreenhouse,
  type GreenhouseResponse,
} from '../../../apps/main/src/discovery/adapters/greenhouse';

const FIXTURE_PATH = resolve(__dirname, '../../../fixtures/greenhouse-sample.json');
const fixture: GreenhouseResponse = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));

describe('greenhouse adapter / normalizeGreenhouse', () => {
  it('maps required fields to the normalized AtsJob shape', () => {
    const jobs = normalizeGreenhouse(fixture);
    expect(jobs.length).toBeGreaterThan(0);
    const swe = jobs.find(j => j.external_id === '4567890')!;
    expect(swe).toBeDefined();
    expect(swe.title).toBe('Software Engineer Intern, Summer 2026');
    expect(swe.location).toBe('New York, NY');
    expect(swe.url).toBe('https://boards.greenhouse.io/acme/jobs/4567890');
    expect(typeof swe.posted_at).toBe('number');
  });

  it('strips HTML from the content field into plain jd_text', () => {
    const jobs = normalizeGreenhouse(fixture);
    const swe = jobs.find(j => j.external_id === '4567890')!;
    expect(swe.jd_text).toBeTruthy();
    expect(swe.jd_text!).not.toContain('<p>');
    expect(swe.jd_text!).not.toContain('<strong>');
    expect(swe.jd_text!).toContain('Software Engineer Intern');
    expect(swe.jd_text!).toContain('TypeScript');
  });

  it('handles missing optional location gracefully', () => {
    const jobs = normalizeGreenhouse(fixture);
    const ds = jobs.find(j => j.external_id === '4567893')!;
    expect(ds).toBeDefined();
    expect(ds.location).toBe('');
  });

  it('skips postings missing required fields (id/title/url)', () => {
    const jobs = normalizeGreenhouse(fixture);
    // The fixture has a posting with empty title (id 4567894) — it must be dropped.
    expect(jobs.find(j => j.external_id === '4567894')).toBeUndefined();
  });

  it('returns [] for an empty board', () => {
    expect(normalizeGreenhouse({ jobs: [] })).toEqual([]);
  });

  it('listJobs fetches and normalizes via an injected fetch', async () => {
    const fake: typeof fetch = async () =>
      new Response(JSON.stringify(fixture), { status: 200, headers: { 'content-type': 'application/json' } });
    const adapter = new GreenhouseAdapter({ fetchImpl: fake });
    const jobs = await adapter.listJobs('acme');
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs[0].external_id).toMatch(/^\d+$/);
  });

  it('sends the JobHunt User-Agent on outbound requests', async () => {
    let captured: Record<string, string> = {};
    const fake: typeof fetch = async (_url, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      captured = h;
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    };
    const adapter = new GreenhouseAdapter({ fetchImpl: fake });
    await adapter.listJobs('acme');
    expect(captured['User-Agent']).toMatch(/^JobHunt\//);
  });
});
