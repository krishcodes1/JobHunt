import { describe, it, expect } from 'vitest';
import { summarizeRepo } from '../../../apps/main/src/agent/tools/summarize-repo';
import { FakeAgentSession } from '../../../apps/main/src/agent/session';
import type { GitHubRepoSummary } from '../../../apps/main/src/enrich/types';

const repo: GitHubRepoSummary = {
  owner: 'kris',
  name: 'expense-tracker',
  full_name: 'kris/expense-tracker',
  url: 'https://github.com/kris/expense-tracker',
  description: 'Personal finance tracker built with SwiftUI and Core Data.',
  language: 'Swift',
  topics: ['swiftui', 'finance'],
  stars: 42,
  readme: '# Expense Tracker\n\nSwiftUI app using Core Data for offline persistence.',
};

describe('summarizeRepo', () => {
  it('returns the bullet string from a clean JSON response', async () => {
    const session = new FakeAgentSession(JSON.stringify({
      bullet: 'Built an iOS expense tracker with SwiftUI and Core Data',
    }));
    const out = await summarizeRepo(session, repo);
    expect(out).toBe('Built an iOS expense tracker with SwiftUI and Core Data');
  });

  it('strips a leading dash if Claude added one', async () => {
    const session = new FakeAgentSession(JSON.stringify({
      bullet: '- Built an iOS app',
    }));
    const out = await summarizeRepo(session, repo);
    expect(out).toBe('Built an iOS app');
  });

  it('handles code-fence-wrapped JSON responses', async () => {
    const session = new FakeAgentSession('```json\n{"bullet":"Built a scheduler"}\n```');
    const out = await summarizeRepo(session, repo);
    expect(out).toBe('Built a scheduler');
  });

  it('returns empty string on unparseable output', async () => {
    const session = new FakeAgentSession('I cannot do that, Dave.');
    const out = await summarizeRepo(session, repo);
    expect(out).toBe('');
  });

  it('returns empty string when bullet field is missing', async () => {
    const session = new FakeAgentSession(JSON.stringify({ result: 'wrong key' }));
    const out = await summarizeRepo(session, repo);
    expect(out).toBe('');
  });

  it('accepts a repo with no README and no topics without crashing', async () => {
    const session = new FakeAgentSession(JSON.stringify({ bullet: 'Built a thing' }));
    const sparseRepo: GitHubRepoSummary = { ...repo, readme: '', topics: [], description: '' };
    const out = await summarizeRepo(session, sparseRepo);
    expect(out).toBe('Built a thing');
  });
});
