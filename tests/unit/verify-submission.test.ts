import { describe, it, expect } from 'vitest';
import { verifySubmission, isConfirmationUrl } from '../../apps/main/src/agent/tools/verify-submission';
import { FakeAgentSession } from '../../apps/main/src/agent/session';

describe('verifySubmission', () => {
  it('parses a clean success response', async () => {
    const scripted = JSON.stringify({ status: 'success', confidence: 0.95, evidence: 'Page shows "Thank you for applying"' });
    const session = new FakeAgentSession(scripted);
    // Deliberately use a URL that does NOT match the URL heuristic, so the
    // agent path is exercised — e.g. `/apply/success-story` wouldn't match
    // but `/confirmation` would short-circuit.
    const res = await verifySubmission(session, { url: 'https://x/apply/1', title: 'Thank you', pageText: 'Thank you for applying' });
    expect(res.status).toBe('success');
    expect(res.confidence).toBeCloseTo(0.95);
    expect(res.evidence).toContain('Thank you');
  });

  it('tolerates code fences', async () => {
    const inner = JSON.stringify({ status: 'failure', confidence: 0.8, evidence: 'Validation errors visible' });
    const session = new FakeAgentSession('```json\n' + inner + '\n```');
    const res = await verifySubmission(session, { url: 'https://x/apply/1', title: '', pageText: '' });
    expect(res.status).toBe('failure');
  });

  it('falls back to uncertain on malformed JSON', async () => {
    const session = new FakeAgentSession('not json at all');
    const res = await verifySubmission(session, { url: 'https://x/apply/1', title: '', pageText: '' });
    expect(res.status).toBe('uncertain');
    expect(res.confidence).toBe(0);
  });

  it('rejects unknown status values', async () => {
    const session = new FakeAgentSession(JSON.stringify({ status: 'maybe', confidence: 0.5, evidence: 'x' }));
    const res = await verifySubmission(session, { url: 'https://x/apply/1', title: '', pageText: '' });
    expect(res.status).toBe('uncertain');
  });

  it('clamps out-of-range confidence to 0', async () => {
    const session = new FakeAgentSession(JSON.stringify({ status: 'success', confidence: 1.5, evidence: 'x' }));
    const res = await verifySubmission(session, { url: 'https://x/apply/1', title: '', pageText: '' });
    expect(res.confidence).toBe(0);
  });

  it('URL heuristic short-circuits a confirmation URL without calling the session', async () => {
    // If the session gets called, this throws — proving we never touched it.
    let called = false;
    const session: any = { run: async () => { called = true; return ''; } };
    const res = await verifySubmission(session, {
      url: 'https://job-boards.greenhouse.io/plscareers/jobs/4456198008/confirmation',
      title: '',
      pageText: '',
    });
    expect(called).toBe(false);
    expect(res.status).toBe('success');
    expect(res.confidence).toBe(1);
    expect(res.evidence).toMatch(/URL/i);
  });
});

describe('isConfirmationUrl', () => {
  it('matches canonical confirmation paths', () => {
    expect(isConfirmationUrl('https://x.com/jobs/1/confirmation')).toBe(true);
    expect(isConfirmationUrl('https://x.com/thank-you')).toBe(true);
    expect(isConfirmationUrl('https://x.com/thankyou')).toBe(true);
    expect(isConfirmationUrl('https://x.com/thanks')).toBe(true);
    expect(isConfirmationUrl('https://x.com/success')).toBe(true);
    expect(isConfirmationUrl('https://x.com/submitted')).toBe(true);
    expect(isConfirmationUrl('https://x.com/application-received')).toBe(true);
    expect(isConfirmationUrl('https://x.com/applied')).toBe(true);
    expect(isConfirmationUrl('https://x.com/done')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isConfirmationUrl('https://x.com/CONFIRMATION')).toBe(true);
    expect(isConfirmationUrl('https://x.com/Thank-You')).toBe(true);
    expect(isConfirmationUrl('https://x.com/SuCcEsS')).toBe(true);
  });

  it('matches nested segments', () => {
    expect(isConfirmationUrl('https://x.com/foo/bar/confirmation')).toBe(true);
    expect(isConfirmationUrl('https://x.com/a/b/thank-you/')).toBe(true);
    expect(isConfirmationUrl('https://job-boards.greenhouse.io/plscareers/jobs/4456198008/confirmation')).toBe(true);
  });

  it('matches segment-prefix (confirmation-page)', () => {
    // "confirmation-page" segment starts with "confirmation"
    expect(isConfirmationUrl('https://x.com/confirmation-page')).toBe(true);
    expect(isConfirmationUrl('https://x.com/thank-you-note')).toBe(true);
  });

  it('rejects non-matching paths', () => {
    expect(isConfirmationUrl('https://x.com/apply')).toBe(false);
    expect(isConfirmationUrl('https://x.com/login')).toBe(false);
    expect(isConfirmationUrl('https://x.com/')).toBe(false);
    expect(isConfirmationUrl('https://x.com/jobs/123')).toBe(false);
    expect(isConfirmationUrl('https://x.com/apply/job/5')).toBe(false);
  });

  it('does not match mid-word substrings (unconfirmation, applied-filter)', () => {
    // "unconfirmation" — "confirmation" is not at the start of the segment
    expect(isConfirmationUrl('https://x.com/unconfirmation')).toBe(false);
    expect(isConfirmationUrl('https://x.com/preapplied')).toBe(false);
    expect(isConfirmationUrl('https://x.com/notsuccess')).toBe(false);
    // But "applied" as its own segment should match
    expect(isConfirmationUrl('https://x.com/applied')).toBe(true);
  });

  it('handles query strings and hashes', () => {
    expect(isConfirmationUrl('https://x.com/confirmation?ref=email')).toBe(true);
    expect(isConfirmationUrl('https://x.com/confirmation#top')).toBe(true);
  });

  it('handles bogus input gracefully', () => {
    expect(isConfirmationUrl('')).toBe(false);
    // typeof-guard covers non-strings; make sure we don't throw:
    expect(isConfirmationUrl(null as any)).toBe(false);
    expect(isConfirmationUrl(undefined as any)).toBe(false);
  });

  it('also accepts path-only inputs (no host)', () => {
    expect(isConfirmationUrl('/confirmation')).toBe(true);
    expect(isConfirmationUrl('/jobs/123/confirmation')).toBe(true);
  });
});
