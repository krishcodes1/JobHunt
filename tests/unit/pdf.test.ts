import { describe, it, expect } from 'vitest';
import { renderResumeHtml } from '../../apps/main/src/browser/pdf';

describe('renderResumeHtml', () => {
  it('produces HTML with ATS-friendly single-column structure', () => {
    const md = `# Kris\n\n## Experience\n- Did a thing.`;
    const html = renderResumeHtml(md);
    expect(html).toContain('<h1>Kris</h1>');
    expect(html).toContain('<h2>Experience</h2>');
    expect(html).toContain('font-family');
    expect(html).not.toContain('<div class="column">'); // no multi-column layouts
  });
});
