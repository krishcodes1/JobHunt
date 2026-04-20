import { describe, it, expect } from 'vitest';
import { draftCoverLetter } from '../../apps/main/src/agent/tools/draft-cover-letter';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import type { UserProfile } from '../../apps/main/src/db/repositories/users';
import fs from 'node:fs';
import path from 'node:path';

const F = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');

const PROFILE: UserProfile = {
  id: 1,
  name: 'Kris Shroff',
  email: 'kris@example.com',
  phone: '555-1234',
  location: 'New York, NY',
  linkedin_url: 'https://linkedin.com/in/krisshroff',
  github_url: 'https://github.com/krishcodes1',
  portfolio_url: '',
  work_auth_status: 'citizen',
  needs_sponsorship: 'no',
  preferred_start: '',
  willing_to_relocate: '',
  pronouns: '',
  over_18: 'yes',
  felony_conviction: 'no',
  background_check_consent: 'yes',
  drug_test_consent: 'yes',
  highest_education: 'bachelors',
  desired_salary: '',
  years_experience: '2',
  how_heard: '',
  created_at: 0,
};

describe('draftCoverLetter', () => {
  it('returns the raw markdown when Claude responds with a plain letter', async () => {
    // Every capitalized token in this letter must trace back to base-resume.md
    // or sample-jd.txt, otherwise the fabrication guard flags it. Lower-case
    // words pass freely — only capitalized multi-letter tokens are tokenized.
    // Guard source pool here: base has {Kris, Shroff, Computer, Science, NYIT,
    // Senior, Experience, Software, Engineering, Intern, Acme, Inc, Summer,
    // Built, Python, FastAPI, RPS, React, Designed, PostgreSQL, Wrote, pytest,
    // Projects, ExpenseTracker, Personal, Node, Postgres, RoundRobinScheduler,
    // CPU, Skills, JavaScript, TypeScript, Git}, and JD has {We, Backend,
    // Engineer, Python, PostgreSQL, REST, APIs, AWS, Docker, Experience}.
    // 200+ words to stay within the length band — lowercased connective tissue
    // carries most of the weight so the guard stays clean.
    const letter = [
      'hi team,',
      '',
      'your Backend Engineer opening caught my eye because of the emphasis on Python services on PostgreSQL — that is exactly the stack i worked with last summer as a Software Engineering Intern, and it is the stack i like best.',
      'at Acme, i built a FastAPI backend that served two thousand requests per second to React clients, with pytest integration tests covering the hot paths, and shipped a couple of small pieces every week.',
      'i also Designed PostgreSQL schemas for financial transactions and cut our p99 query time by forty percent, so the emphasis on REST APIs and writing pytest tests in the role is squarely in my lane, and something i enjoy.',
      'outside of work, i spend weekends on side projects like ExpenseTracker, a personal finance app built with React, Node, and Postgres, and on RoundRobinScheduler, a CPU scheduling simulator in C++ that taught me a lot about trade offs under load.',
      'those projects plus coursework at NYIT in databases and algorithms gave me a strong foundation for the kinds of backend problems your team tackles daily, and they also gave me practice shipping alone.',
      'i would be happy to walk through any of these in more depth, or to share the FastAPI repo if that would help the conversation along or shorten the interview loop in any way.',
      'i appreciate the time and i look forward to hearing more about the team.',
      '',
      'thanks,',
      'Kris',
    ].join('\n');

    const session = new FakeAgentSession(letter);
    const out = await draftCoverLetter(session, {
      base_md: F('base-resume.md'),
      jd_text: F('sample-jd.txt'),
      job_title: 'Backend Engineer',
      job_company: 'Example Co',
      user_profile: PROFILE,
    });

    expect(out.letter_md).toContain('Backend Engineer');
    expect(out.letter_md).toContain('FastAPI');
    expect(out.fabrication.flagged).toEqual([]);
    // No length warning for a well-sized letter
    expect(out.tone_notes.every(n => !n.startsWith('length_warning'))).toBe(true);
  });

  it('flags fabrication when the model invents a company or technology', async () => {
    const badLetter = [
      'Hi team,',
      '',
      'I am excited to bring my Kubernetes-native work at Google to your team.',
      'At Acme I built a Python / FastAPI backend that served 2k RPS.',
    ].join('\n');
    const session = new FakeAgentSession(badLetter);
    const out = await draftCoverLetter(session, {
      base_md: F('base-resume.md'),
      jd_text: F('sample-jd.txt'),
      job_title: 'Backend Engineer',
      job_company: 'Example Co',
      user_profile: PROFILE,
    });
    expect(out.fabrication.flagged).toEqual(
      expect.arrayContaining(['Kubernetes', 'Google']),
    );
  });

  it('coerces a JSON-wrapped response back to raw markdown', async () => {
    const inner = JSON.stringify({
      letter_md: '# Kris Shroff\n\nComputer Science senior at NYIT. Applied to your Backend role.',
      tone_notes: ['Leaned slightly concise'],
    });
    const session = new FakeAgentSession('```json\n' + inner + '\n```');
    const out = await draftCoverLetter(session, {
      base_md: F('base-resume.md'),
      jd_text: F('sample-jd.txt'),
      job_title: 'Backend Engineer',
      job_company: 'Example Co',
      user_profile: PROFILE,
      tone: 'concise',
    });
    expect(out.letter_md).toContain('Kris Shroff');
    expect(out.letter_md).toContain('NYIT');
    expect(out.tone_notes).toContain('Leaned slightly concise');
  });

  it('returns length warning notes when the letter is too short', async () => {
    const short = 'Hi team, I am Kris. I would love to join. Best, Kris';
    const session = new FakeAgentSession(short);
    const out = await draftCoverLetter(session, {
      base_md: F('base-resume.md'),
      jd_text: F('sample-jd.txt'),
      job_title: 'Backend Engineer',
      job_company: 'Example Co',
      user_profile: PROFILE,
    });
    expect(out.tone_notes.some(n => n.includes('length_warning'))).toBe(true);
    expect(out.tone_notes.some(n => n.includes('below 200'))).toBe(true);
  });

  it('accepts tone variants without throwing', async () => {
    const letter = 'Hi team, I am Kris and I build Python backends. Best, Kris';
    const tones: Array<'neutral' | 'enthusiastic' | 'concise'> = ['neutral', 'enthusiastic', 'concise'];
    for (const tone of tones) {
      const session = new FakeAgentSession(letter);
      const out = await draftCoverLetter(session, {
        base_md: F('base-resume.md'),
        jd_text: F('sample-jd.txt'),
        job_title: 'Backend Engineer',
        job_company: 'Example Co',
        user_profile: PROFILE,
        tone,
      });
      expect(typeof out.letter_md).toBe('string');
      expect(out.letter_md.length).toBeGreaterThan(0);
    }
  });

  it('defaults to neutral tone when none is provided', async () => {
    // This is a behavioral test — we can't inspect the prompt directly from
    // outside the tool, but we assert that omitting `tone` does not throw and
    // the result is structurally sound.
    const session = new FakeAgentSession('Hi team, I am Kris. Best, Kris');
    const out = await draftCoverLetter(session, {
      base_md: F('base-resume.md'),
      jd_text: F('sample-jd.txt'),
      job_title: 'Backend Engineer',
      job_company: 'Example Co',
      user_profile: PROFILE,
      // tone deliberately omitted
    });
    expect(out.letter_md).toContain('Kris');
    expect(Array.isArray(out.tone_notes)).toBe(true);
    expect(out.fabrication).toHaveProperty('flagged');
  });
});
