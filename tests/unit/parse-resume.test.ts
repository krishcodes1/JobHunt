import { describe, it, expect } from 'vitest';
import { parseResume } from '../../apps/main/src/agent/tools/parse-resume';
import { extractJson } from '../../apps/main/src/agent/json';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const fixture = fs.readFileSync(path.join(__dirname, '../../fixtures/sample-resume.txt'), 'utf8');

describe('extractJson', () => {
  it('returns plain JSON untouched', () => {
    expect(extractJson('{"a": 1}')).toBe('{"a": 1}');
  });

  it('strips ```json ... ``` code fences', () => {
    const wrapped = '```json\n{"a": 1}\n```';
    expect(extractJson(wrapped)).toBe('{"a": 1}');
  });

  it('strips ``` ... ``` (no language) code fences', () => {
    const wrapped = '```\n{"a": 1}\n```';
    expect(extractJson(wrapped)).toBe('{"a": 1}');
  });

  it('strips prose before and after JSON', () => {
    const wrapped = 'Here is the JSON:\n{"a": 1}\nHope that helps!';
    expect(extractJson(wrapped)).toBe('{"a": 1}');
  });
});

describe('parseResume', () => {
  it('returns base_md + all_skills_md from a clean JSON response', async () => {
    const scripted = JSON.stringify({
      base_md: `# Jane Doe\n\n## Experience\n\n### Software Engineering Intern, Acme Corp\nSummer 2025\n- Built a Python/FastAPI backend.`,
      all_skills_md: 'Python, FastAPI, PostgreSQL, Git',
    });
    const session = new FakeAgentSession(scripted);
    const out = await parseResume(session, fixture);
    expect(out.base_md).toContain('# Jane Doe');
    expect(out.all_skills_md).toContain('Python');
  });

  it('handles code-fence-wrapped JSON from Claude (the common real-world case)', async () => {
    const inner = JSON.stringify({
      base_md: '# Krish Shroff\n\n## EDUCATION\n### New York Institute of Technology',
      all_skills_md: 'Python, JavaScript',
    });
    const wrapped = '```json\n' + inner + '\n```';
    const session = new FakeAgentSession(wrapped);
    const out = await parseResume(session, fixture);
    expect(out.base_md).toContain('# Krish Shroff');
    expect(out.base_md).toContain('New York Institute of Technology');
    expect(out.all_skills_md).toBe('Python, JavaScript');
  });

  it('handles prose before and after the JSON', async () => {
    const inner = JSON.stringify({ base_md: '# Kris', all_skills_md: 'Python' });
    const wrapped = 'Here is the JSON you requested:\n\n' + inner + '\n\nLet me know if you need anything else.';
    const session = new FakeAgentSession(wrapped);
    const out = await parseResume(session, fixture);
    expect(out.base_md).toBe('# Kris');
    expect(out.all_skills_md).toBe('Python');
  });

  it('supplies empty skills when all_skills_md is missing but base_md is present', async () => {
    const session = new FakeAgentSession(JSON.stringify({ base_md: '# Kris' }));
    const out = await parseResume(session, fixture);
    expect(out.base_md).toBe('# Kris');
    expect(out.all_skills_md).toBe('');
  });

  it('falls back to raw text when the response cannot be parsed at all', async () => {
    const session = new FakeAgentSession('something that is not json at all');
    const out = await parseResume(session, fixture);
    expect(out.base_md).toBe(fixture);
    expect(out.all_skills_md).toBe('');
  });

  it('falls back to raw text when JSON has an empty base_md', async () => {
    const session = new FakeAgentSession(JSON.stringify({ base_md: '   ', all_skills_md: 'x' }));
    const out = await parseResume(session, fixture);
    expect(out.base_md).toBe(fixture);
    expect(out.all_skills_md).toBe('');
  });
});
