import { describe, it, expect } from 'vitest';
import { verifySubmission } from '../../apps/main/src/agent/tools/verify-submission';
import { FakeAgentSession } from '../../apps/main/src/agent/session';

describe('verifySubmission', () => {
  it('parses a clean success response', async () => {
    const scripted = JSON.stringify({ status: 'success', confidence: 0.95, evidence: 'Page shows "Thank you for applying"' });
    const session = new FakeAgentSession(scripted);
    const res = await verifySubmission(session, { url: 'https://x/confirmation', title: 'Thank you', pageText: 'Thank you for applying' });
    expect(res.status).toBe('success');
    expect(res.confidence).toBeCloseTo(0.95);
    expect(res.evidence).toContain('Thank you');
  });

  it('tolerates code fences', async () => {
    const inner = JSON.stringify({ status: 'failure', confidence: 0.8, evidence: 'Validation errors visible' });
    const session = new FakeAgentSession('```json\n' + inner + '\n```');
    const res = await verifySubmission(session, { url: 'https://x', title: '', pageText: '' });
    expect(res.status).toBe('failure');
  });

  it('falls back to uncertain on malformed JSON', async () => {
    const session = new FakeAgentSession('not json at all');
    const res = await verifySubmission(session, { url: 'https://x', title: '', pageText: '' });
    expect(res.status).toBe('uncertain');
    expect(res.confidence).toBe(0);
  });

  it('rejects unknown status values', async () => {
    const session = new FakeAgentSession(JSON.stringify({ status: 'maybe', confidence: 0.5, evidence: 'x' }));
    const res = await verifySubmission(session, { url: 'https://x', title: '', pageText: '' });
    expect(res.status).toBe('uncertain');
  });

  it('clamps out-of-range confidence to 0', async () => {
    const session = new FakeAgentSession(JSON.stringify({ status: 'success', confidence: 1.5, evidence: 'x' }));
    const res = await verifySubmission(session, { url: 'https://x', title: '', pageText: '' });
    expect(res.confidence).toBe(0);
  });
});
