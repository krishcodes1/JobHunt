import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LeverAdapter,
  normalizeLever,
  type LeverJob,
} from '../../../apps/main/src/discovery/adapters/lever';

const FIXTURE_PATH = resolve(__dirname, '../../../fixtures/lever-sample.json');
const fixture: LeverJob[] = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));

describe('lever adapter / normalizeLever', () => {
  it('maps Lever fields to the normalized AtsJob shape', () => {
    const jobs = normalizeLever(fixture);
    expect(jobs.length).toBeGreaterThan(0);
    const fe = jobs.find(j => j.external_id === 'abc-123-uuid')!;
    expect(fe).toBeDefined();
    expect(fe.title).toBe('Software Engineer, Frontend');
    expect(fe.location).toContain('New York, NY');
    expect(fe.url).toBe('https://jobs.lever.co/acme/abc-123-uuid');
    // createdAt is ms → posted_at must be seconds
    expect(fe.posted_at).toBe(Math.floor(1745654400000 / 1000));
    expect(fe.jd_text).toContain('TypeScript');
  });

  it('leaves jd_text null when descriptionPlain is missing', () => {
    const jobs = normalizeLever(fixture);
    const designer = jobs.find(j => j.external_id === 'ghi-789-uuid')!;
    expect(designer).toBeDefined();
    expect(designer.jd_text).toBeNull();
  });

  it('handles missing createdAt by setting posted_at to null', () => {
    const jobs = normalizeLever(fixture);
    const designer = jobs.find(j => j.external_id === 'ghi-789-uuid')!;
    expect(designer.posted_at).toBeNull();
  });

  it('skips postings missing required fields', () => {
    const jobs = normalizeLever(fixture);
    expect(jobs.find(j => j.external_id === 'jkl-000-uuid')).toBeUndefined();
  });

  it('treats an empty list as empty output', () => {
    expect(normalizeLever([])).toEqual([]);
  });

  it('listJobs fetches via injected fetch and normalizes', async () => {
    const fake: typeof fetch = async () =>
      new Response(JSON.stringify(fixture), { status: 200, headers: { 'content-type': 'application/json' } });
    const adapter = new LeverAdapter({ fetchImpl: fake });
    const jobs = await adapter.listJobs('acme');
    expect(jobs.length).toBeGreaterThan(0);
  });

  it('sends the JobHunt User-Agent header', async () => {
    let ua = '';
    const fake: typeof fetch = async (_url, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      ua = h['User-Agent'] ?? '';
      return new Response(JSON.stringify([]), { status: 200 });
    };
    const adapter = new LeverAdapter({ fetchImpl: fake });
    await adapter.listJobs('acme');
    expect(ua).toMatch(/^JobHunt\//);
  });
});
