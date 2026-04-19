import { describe, it, expect } from 'vitest';
import { tailorResume } from '../../apps/main/src/agent/tools/tailor-resume';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const F = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');

describe('tailorResume', () => {
  it('returns tailored markdown and a diff summary', async () => {
    // Summary line uses `Computer Science` / `NYIT` as its only capitalized
    // tokens, and both appear in base-resume.md, so the fabrication guard sees
    // no unknowns. `Backend-leaning` or `CS` or `Python-focused` would each get
    // flagged — `Backend`, `CS`, and compound tokens aren't in base/skills.
    // The scripted text is a test double; we phrase it to exercise the guard
    // positively rather than loosen the guard to accommodate synthetic text.
    const scripted = `# Kris Shroff\n\nComputer Science senior at NYIT focused on backend development.\n\n## Experience\n\n**Software Engineering Intern** — Acme, Inc. (Summer 2025)\n- Built a Python/FastAPI backend serving 2k RPS, tested with pytest.\n- Designed PostgreSQL schemas; reduced p99 query time by 40%.\n\n## Skills\nPython, FastAPI, PostgreSQL, pytest, Docker, AWS`;
    const session = new FakeAgentSession(JSON.stringify({ tailored_md: scripted }));
    const out = await tailorResume(session, {
      base_md: F('base-resume.md'),
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.tailored_md).toContain('pytest');
    expect(out.tailored_md).toContain('PostgreSQL');
    expect(out.fabrication.flagged).toEqual([]);
  });

  it('surfaces fabrication warnings', async () => {
    const scripted = JSON.stringify({
      tailored_md: `# Kris\nBuilt a Kubernetes-native service at Google.`,
    });
    const session = new FakeAgentSession(scripted);
    const out = await tailorResume(session, {
      base_md: F('base-resume.md'),
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.fabrication.flagged).toEqual(expect.arrayContaining(['Kubernetes', 'Google']));
  });

  it('handles code-fence-wrapped JSON from Claude', async () => {
    const inner = JSON.stringify({
      tailored_md: '# Kris Shroff\n\nComputer Science senior at NYIT.\n\n## Skills\nPython, pytest',
    });
    const session = new FakeAgentSession('```json\n' + inner + '\n```');
    const out = await tailorResume(session, {
      base_md: F('base-resume.md'),
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.tailored_md).toContain('# Kris Shroff');
    expect(out.tailored_md).toContain('pytest');
  });

  it('falls back to the base resume when the model returns non-JSON', async () => {
    const base = F('base-resume.md');
    const session = new FakeAgentSession('not json at all');
    const out = await tailorResume(session, {
      base_md: base,
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.tailored_md).toBe(base);
    expect(out.fabrication.flagged).toEqual([]); // base is by definition fabrication-free
  });

  it('falls back to the base resume when the JSON omits tailored_md', async () => {
    const base = F('base-resume.md');
    const session = new FakeAgentSession('{}');
    const out = await tailorResume(session, {
      base_md: base,
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.tailored_md).toBe(base);
  });
});
