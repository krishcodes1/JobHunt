import { describe, it, expect } from 'vitest';
import { checkFabrication } from '../../apps/main/src/agent/tools/fabrication-guard';

describe('checkFabrication', () => {
  const baseMd = `# Kris\nExperience: built a FastAPI backend at Acme. Used PostgreSQL.`;
  const skillsMd = `Python, FastAPI, PostgreSQL, React`;

  it('returns empty flagged list when tailored stays within known entities', () => {
    const tailoredMd = `# Kris\nBuilt a Python FastAPI backend at Acme on PostgreSQL.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toEqual([]);
  });

  it('flags an invented technology not in base or skills', () => {
    const tailoredMd = `# Kris\nBuilt a Kubernetes-native FastAPI backend at Acme.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toContain('Kubernetes');
  });

  it('flags an invented employer', () => {
    const tailoredMd = `# Kris\nBuilt a FastAPI backend at Google.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toContain('Google');
  });

  it('does not flag ALL-CAPS section headers like PROJECTS, EXPERIENCE, SKILLS', () => {
    const tailoredMd = `# Kris\n## EXPERIENCE\n## PROJECTS\n## SKILLS`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toEqual([]);
  });
});
