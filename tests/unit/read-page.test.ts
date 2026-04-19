import { describe, it, expect } from 'vitest';
import { extractJobFromDom } from '../../apps/main/src/agent/tools/read-page';
import fs from 'node:fs';
import path from 'node:path';

describe('extractJobFromDom', () => {
  it('extracts title, company, and jd_text from a Greenhouse-like page', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../fixtures/greenhouse-job-page.html'), 'utf8');
    const out = extractJobFromDom(html);
    expect(out.title).toContain('Senior Software Engineer');
    expect(out.company).toContain('Acme');
    expect(out.jd_text.toLowerCase()).toContain('python');
  });
});
