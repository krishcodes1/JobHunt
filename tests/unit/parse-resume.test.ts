import { describe, it, expect } from 'vitest';
import { parseResume } from '../../apps/main/src/agent/tools/parse-resume';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const fixture = fs.readFileSync(path.join(__dirname, '../../fixtures/sample-resume.txt'), 'utf8');

describe('parseResume', () => {
  it('returns base_md + all_skills_md from a scripted Claude response', async () => {
    const scripted = JSON.stringify({
      base_md: `# Jane Doe\n\njane@example.com · (555) 123-4567 · New York, NY\n\n## Experience\n\n### Software Engineering Intern, Acme Corp\nSummer 2025\n- Built a Python/FastAPI backend serving 2k RPS.\n- Designed PostgreSQL schemas; cut p99 query time by 40%.\n- Wrote integration tests in pytest.\n\n## Projects\n\n**ExpenseTracker** — Personal finance app (React + Node + Postgres).\n**RoundRobinScheduler** — CPU scheduling simulator in C++.\n\n## Skills\n\nPython, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git`,
      all_skills_md: 'Python, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git',
    });
    const session = new FakeAgentSession(scripted);
    const out = await parseResume(session, fixture);
    expect(out.base_md).toContain('# Jane Doe');
    expect(out.base_md).toContain('## Experience');
    expect(out.all_skills_md).toContain('Python');
  });

  it('throws a clear error when the model returns non-JSON', async () => {
    const session = new FakeAgentSession('not json');
    await expect(parseResume(session, fixture)).rejects.toThrow(/did not return valid JSON/);
  });

  it('throws when required fields are missing', async () => {
    const session = new FakeAgentSession('{"base_md": "x"}');
    await expect(parseResume(session, fixture)).rejects.toThrow(/missing string field/);
  });
});
