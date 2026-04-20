import { describe, it, expect } from 'vitest';
import { classifyPage } from '../../apps/main/src/agent/tools/classify-page';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const F = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');

describe('classifyPage', () => {
  it('returns a classification from a clean JSON response', async () => {
    const scripted = JSON.stringify({
      kind: 'login',
      confidence: 0.92,
      fields: {
        email_selector: '#email',
        password_selector: '#password',
        submit_selector: '#signin',
      },
    });
    const session = new FakeAgentSession(scripted);
    const res = await classifyPage(session, { url: 'https://jobs.example.com/login', html: F('login-page.html') });
    expect(res.kind).toBe('login');
    expect(res.confidence).toBeCloseTo(0.92);
    expect(res.fields.email_selector).toBe('#email');
    expect(res.fields.submit_selector).toBe('#signin');
  });

  it('tolerates code-fence-wrapped JSON', async () => {
    const inner = JSON.stringify({
      kind: 'signup',
      confidence: 0.88,
      fields: {
        email_selector: '#email',
        password_selector: '#password',
        confirm_password_selector: '#confirm',
        submit_selector: '#create',
      },
    });
    const session = new FakeAgentSession('```json\n' + inner + '\n```');
    const res = await classifyPage(session, { url: 'https://jobs.example.com/register', html: F('signup-page.html') });
    expect(res.kind).toBe('signup');
    expect(res.fields.confirm_password_selector).toBe('#confirm');
  });

  it('returns unknown on malformed JSON', async () => {
    const session = new FakeAgentSession('not json');
    const res = await classifyPage(session, { url: 'https://x', html: '<html></html>' });
    expect(res.kind).toBe('unknown');
    expect(res.confidence).toBe(0);
    expect(res.fields).toEqual({});
  });

  it('rejects unknown kind values and returns unknown', async () => {
    const session = new FakeAgentSession(JSON.stringify({ kind: 'bogus', confidence: 1, fields: {} }));
    const res = await classifyPage(session, { url: 'https://x', html: '<html></html>' });
    expect(res.kind).toBe('unknown');
  });

  it('drops non-string field selectors', async () => {
    const session = new FakeAgentSession(JSON.stringify({
      kind: 'login', confidence: 0.5,
      fields: { email_selector: '#email', password_selector: 12345, submit_selector: '#signin', extra_selector: '#x' },
    }));
    const res = await classifyPage(session, { url: 'https://x', html: '<html></html>' });
    expect(res.fields.email_selector).toBe('#email');
    expect(res.fields.password_selector).toBeUndefined();
    expect(res.fields.submit_selector).toBe('#signin');
    // extra_selector is not part of PageFields — shouldn't leak onto result
    expect((res.fields as any).extra_selector).toBeUndefined();
  });
});
