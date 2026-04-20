import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { prepForInterview, PrepPack } from '../../apps/main/src/agent/tools/prep-for-interview';
import { FakeAgentSession } from '../../apps/main/src/agent/session';

const F = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');

function makePack(overrides: Partial<PrepPack> = {}): PrepPack {
  // Note on content: talking_points + flashcards are scanned by the
  // fabrication guard, which flags capitalized tokens not in base_md or the
  // JD. We deliberately phrase the test text so every capitalized token
  // either appears in fixtures/base-resume.md, fixtures/sample-jd.txt, or
  // is in the guard's STOPWORDS set.
  return {
    questions: [
      { question: 'Tell me about a time you debugged a hard issue.', category: 'behavioral', why_relevant: 'JD lists production debugging as a core responsibility.' },
      { question: 'Describe a deadline you almost missed.', category: 'behavioral', why_relevant: 'Role ships weekly; tight deadlines are routine.' },
      { question: 'How have you led a technical decision?', category: 'behavioral', why_relevant: 'JD emphasizes ownership of the backend architecture.' },
      { question: 'How do you prioritize competing work?', category: 'behavioral', why_relevant: 'Multiple stakeholders mentioned in the JD.' },
      { question: 'Walk through how you would design a rate-limiter in Python.', category: 'technical', why_relevant: 'JD lists Python and high-traffic systems.' },
      { question: 'How does pytest parametrization differ from fixtures?', category: 'technical', why_relevant: 'JD requires pytest proficiency.' },
      { question: 'Explain PostgreSQL index types and when to use each.', category: 'technical', why_relevant: 'JD lists PostgreSQL schema design as a core responsibility.' },
      { question: 'Walk through FastAPI dependency injection.', category: 'technical', why_relevant: 'JD explicitly lists FastAPI.' },
    ],
    // Evidence strings mirror real resume sentences so the guard sees no novel capitalized tokens.
    talking_points: [
      { topic: 'Python / FastAPI backend', evidence_from_resume: 'Built a Python / FastAPI backend serving 2k RPS to React clients.', question_ids: [5, 8] },
      { topic: 'PostgreSQL schema work', evidence_from_resume: 'Designed PostgreSQL schemas for financial transactions.', question_ids: [7] },
      { topic: 'pytest integration tests', evidence_from_resume: 'Wrote integration tests in pytest.', question_ids: [6] },
    ],
    questions_for_them: [
      'how is the current FastAPI backend structured across services?',
      'what does the PostgreSQL migration story look like on this team?',
      'how often do on-call rotations cover the rate-limiting layer?',
    ],
    flashcards: [],
    ...overrides,
  };
}

describe('prepForInterview', () => {
  const baseInput = {
    base_md: F('base-resume.md'),
    jd_text: F('sample-jd.txt'),
    job_title: 'Backend Engineer',
    job_company: 'Acme',
  };

  it('parses a valid technical-round response with 5 flashcards', async () => {
    const pack = makePack({
      // All concept + note copy uses lowercase for technical terms to avoid
      // flagging common English words that start capitalized. The guard is
      // designed to catch proper nouns, not sentence-initial verbs.
      flashcards: [
        { concept: 'fastapi dependency injection', note: 'fastapi uses the depends helper at function signatures.' },
        { concept: 'postgresql btree index', note: 'default index type, good for equality and range queries.' },
        { concept: 'pytest fixtures', note: 'decorator-based setup, with session / module / function scopes.' },
        { concept: 'pytest parametrize', note: 'one test body, many input combinations.' },
        { concept: 'rate limiting token bucket', note: 'refill rate controls the steady-state throughput.' },
      ],
    });
    const session = new FakeAgentSession(JSON.stringify(pack));
    const out = await prepForInterview(session, { ...baseInput, round_type: 'technical' });

    expect(out.questions).toHaveLength(8);
    expect(out.talking_points).toHaveLength(3);
    expect(out.questions_for_them).toHaveLength(3);
    expect(out.flashcards).toHaveLength(5);
    expect(out.questions[0].category).toBe('behavioral');
    expect(out.questions[4].category).toBe('technical');
    expect(out.fabrication.flagged).toEqual([]);
  });

  it('parses a code-fence-wrapped response (```json ... ```)', async () => {
    const pack = makePack();
    const fenced = '```json\n' + JSON.stringify(pack) + '\n```';
    const session = new FakeAgentSession(fenced);
    const out = await prepForInterview(session, { ...baseInput, round_type: 'behavioral' });
    expect(out.questions).toHaveLength(8);
    expect(out.flashcards).toEqual([]);
  });

  it('parses a response prefixed with prose before the JSON', async () => {
    const pack = makePack();
    const prefixed = 'Here is your prep pack:\n\n' + JSON.stringify(pack);
    const session = new FakeAgentSession(prefixed);
    const out = await prepForInterview(session, { ...baseInput, round_type: 'behavioral' });
    expect(out.questions_for_them).toHaveLength(3);
  });

  it('throws a clear error when the model returns unparseable text', async () => {
    const session = new FakeAgentSession('not json at all, just a sentence.');
    await expect(
      prepForInterview(session, { ...baseInput, round_type: 'behavioral' }),
    ).rejects.toThrow(/did not return parseable JSON/);
  });

  it('throws when JSON is parseable but the shape is wrong', async () => {
    // Missing `questions_for_them` and `flashcards`.
    const session = new FakeAgentSession(JSON.stringify({ questions: [], talking_points: [] }));
    await expect(
      prepForInterview(session, { ...baseInput, round_type: 'behavioral' }),
    ).rejects.toThrow(/PrepPack shape/);
  });

  it('throws when a question is missing a required field', async () => {
    const bad = makePack();
    // Remove category to invalidate the shape.
    const mangled = JSON.parse(JSON.stringify(bad));
    delete mangled.questions[0].category;
    const session = new FakeAgentSession(JSON.stringify(mangled));
    await expect(
      prepForInterview(session, { ...baseInput, round_type: 'behavioral' }),
    ).rejects.toThrow(/PrepPack shape/);
  });

  it('behavioral round: drops any flashcards the model slips in', async () => {
    const pack = makePack({
      flashcards: [{ concept: 'Should not appear', note: 'behavioral should not have flashcards' }],
    });
    const session = new FakeAgentSession(JSON.stringify(pack));
    const out = await prepForInterview(session, { ...baseInput, round_type: 'behavioral' });
    expect(out.flashcards).toEqual([]);
  });

  it('onsite round: drops any flashcards the model slips in', async () => {
    const pack = makePack({
      flashcards: [{ concept: 'Onsite', note: 'also should not appear' }],
    });
    const session = new FakeAgentSession(JSON.stringify(pack));
    const out = await prepForInterview(session, { ...baseInput, round_type: 'onsite' });
    expect(out.flashcards).toEqual([]);
  });

  it('flags fabricated technologies / companies in talking points', async () => {
    // Resume has FastAPI/PostgreSQL/pytest; JD has the same.
    // We inject a made-up company "Globex" and made-up tech "Terraform" that
    // appears in neither base resume nor JD.
    const pack = makePack({
      talking_points: [
        { topic: 'Worked at Globex on Terraform', evidence_from_resume: 'Deployed Terraform at Globex', question_ids: [1] },
        { topic: 'Python/FastAPI background', evidence_from_resume: 'Built FastAPI backends with Python', question_ids: [5] },
      ],
    });
    const session = new FakeAgentSession(JSON.stringify(pack));
    const out = await prepForInterview(session, { ...baseInput, round_type: 'behavioral' });
    expect(out.fabrication.flagged).toEqual(expect.arrayContaining(['Globex', 'Terraform']));
  });

  it('does not flag content that traces back to the JD', async () => {
    // The JD mentions Python, FastAPI, PostgreSQL. Talking points reference
    // them — nothing should be flagged.
    const pack = makePack();
    const session = new FakeAgentSession(JSON.stringify(pack));
    const out = await prepForInterview(session, { ...baseInput, round_type: 'technical' });
    // base-resume.md + sample-jd.txt cover the tokens used in makePack().
    expect(out.fabrication.flagged).toEqual([]);
  });
});
