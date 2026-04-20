import React, { useMemo, useState } from 'react';
import { api } from '../ipc';
import { Icon } from './Icon';

interface FilledField { label: string; value: string; selector: string }
interface UnfilledField { label: string; selector: string; reason: string }

interface SubmissionVerdict {
  status: 'success' | 'failure' | 'uncertain';
  confidence: number;
  evidence: string;
  post_submit_url?: string;
  post_submit_title?: string;
  post_submit_screenshot?: string | null;
  submitted_at?: string;
}

interface Props {
  application: {
    id: number;
    screenshot_path: string | null;
    filled_fields_json: string | null;
    submitted_at: number | null;
    outcome: string | null;
  };
  onSubmitted: () => void;
}

/** Parse the outcome column. Old rows have a plain string; new rows have JSON. */
function parseOutcome(raw: string | null): SubmissionVerdict | { plain: string } | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && typeof obj.status === 'string') {
      return obj as SubmissionVerdict;
    }
  } catch { /* not JSON */ }
  return { plain: raw };
}

function verdictStyle(status: SubmissionVerdict['status']): { banner: string; icon: React.ReactNode; label: string } {
  if (status === 'success') return { banner: 'jh-banner jh-banner--info', icon: <Icon.Check />, label: 'Submitted — confirmed' };
  if (status === 'failure') return { banner: 'jh-banner jh-banner--error', icon: <Icon.Warning />, label: 'Submission appears to have failed' };
  return { banner: 'jh-banner jh-banner--warning', icon: <Icon.Warning />, label: 'Submitted — needs your eye' };
}

export function ReviewPanel({ application, onSubmitted }: Props) {
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmissionVerdict | { error: string } | null>(null);
  const [manual, setManual] = useState<Record<string, string>>({});

  const parsed = useMemo<{ filled: FilledField[]; unfilled: UnfilledField[] }>(() => {
    try {
      const j = JSON.parse(application.filled_fields_json ?? '{"filled":[],"unfilled":[]}');
      return {
        filled: Array.isArray(j.filled) ? j.filled : [],
        unfilled: Array.isArray(j.unfilled) ? j.unfilled : [],
      };
    } catch {
      return { filled: [], unfilled: [] };
    }
  }, [application.filled_fields_json]);

  const storedOutcome = useMemo(() => parseOutcome(application.outcome), [application.outcome]);
  const liveOutcome = result && 'error' in result ? null : (result as SubmissionVerdict | null);
  const verdict: SubmissionVerdict | null =
    liveOutcome ??
    (storedOutcome && !('plain' in storedOutcome) ? storedOutcome : null);

  const alreadySubmitted = application.submitted_at !== null && application.submitted_at !== undefined;

  async function handleSubmit() {
    setSubmitting(true); setResult(null);
    try {
      const manual_fills = Object.entries(manual)
        .filter(([, v]) => v.trim().length > 0)
        .map(([selector, value]) => ({ selector, value }));
      const r = await api.application.submit(application.id, manual_fills) as any;
      setResult({
        status: r.status ?? 'uncertain',
        confidence: r.confidence ?? 0,
        evidence: r.evidence ?? '',
        post_submit_url: r.post_submit_url,
        post_submit_title: r.post_submit_title,
        post_submit_screenshot: r.post_submit_screenshot ?? null,
      });
      onSubmitted();
    } catch (e: any) {
      setResult({ error: e?.message ?? String(e) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="jh-section">
      <div className="jh-section__title">Review &amp; submit</div>
      <p className="jh-section__hint">
        JobHunt filled the fields below in a kept-alive Chromium page. Review the
        screenshot, fill any remaining open-ended questions, then click submit.
        The actual Submit click happens on the live application form.
      </p>

      {application.screenshot_path && (
        <img
          src={`file://${application.screenshot_path}`}
          className="jh-apply-screenshot"
          alt="Filled application form"
        />
      )}

      {parsed.filled.length > 0 ? (
        <table className="jh-field-table">
          <thead>
            <tr><th>Field</th><th>Value</th></tr>
          </thead>
          <tbody>
            {parsed.filled.map((f, i) => (
              <tr key={i}>
                <td>{f.label}</td>
                <td><code>{f.value}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="jh-empty__body" style={{ textAlign: 'left', margin: '0 0 16px' }}>
          No fields were auto-filled. You may need to submit via the visible browser
          (<code>JOBHUNT_HEADFUL=1</code>).
        </p>
      )}

      {parsed.unfilled.length > 0 && (
        <div className="jh-manual-fill">
          <div className="jh-section__title">Unfilled fields</div>
          <p className="jh-section__hint">
            Open-ended or missing-profile fields. Type a value below and it'll be
            filled right before submit.
          </p>
          {parsed.unfilled.map((u, i) => {
            const canManualFill = u.reason === 'open_ended' || u.reason === 'no_value';
            return (
              <div key={i} className="jh-field">
                <span className="jh-field__label">
                  {u.label} <em style={{ color: 'var(--jh-text-subtle)', fontWeight: 400 }}>({u.reason})</em>
                </span>
                {canManualFill ? (
                  <input
                    className="jh-input"
                    placeholder="Type a value…"
                    value={manual[u.selector] ?? ''}
                    onChange={e => setManual(m => ({ ...m, [u.selector]: e.target.value }))}
                    disabled={submitting || alreadySubmitted}
                  />
                ) : (
                  <p className="jh-section__hint" style={{ margin: 0 }}>
                    Skipped as sensitive. Fill it in the live browser session if required.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="jh-save-row">
        <button
          className="jh-btn jh-btn--primary"
          onClick={handleSubmit}
          disabled={submitting || alreadySubmitted}
        >
          {submitting ? 'Submitting…' : alreadySubmitted ? 'Already submitted' : 'Submit application'}
        </button>
      </div>

      {/* Structured submission verdict */}
      {verdict && <SubmissionVerdictCard verdict={verdict} />}

      {/* Legacy plain-text outcome (pre-verify rows) */}
      {!verdict && storedOutcome && 'plain' in storedOutcome && (
        <div className="jh-banner jh-banner--info" style={{ marginTop: 'var(--jh-s-4)' }}>
          <Icon.Check /> <span>{storedOutcome.plain}</span>
        </div>
      )}

      {/* Live submit error */}
      {result && 'error' in result && (
        <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-4)' }}>
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">{result.error}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setResult(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

function SubmissionVerdictCard({ verdict }: { verdict: SubmissionVerdict }) {
  const style = verdictStyle(verdict.status);
  const confidencePct = Math.round((verdict.confidence ?? 0) * 100);

  return (
    <div className="jh-verdict">
      <div className={style.banner} role="status" style={{ marginTop: 'var(--jh-s-4)', marginBottom: 'var(--jh-s-3)' }}>
        <span className="jh-banner__icon">{style.icon}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>
            {style.label}
            {confidencePct > 0 && (
              <span style={{ fontWeight: 400, opacity: 0.75, marginLeft: 8 }}>
                {confidencePct}% confidence
              </span>
            )}
          </div>
          {verdict.evidence && (
            <div style={{ fontSize: 13, marginTop: 2, opacity: 0.92 }}>
              {verdict.evidence}
            </div>
          )}
        </div>
      </div>

      {(verdict.post_submit_url || verdict.post_submit_title) && (
        <p className="jh-section__hint" style={{ margin: '0 0 var(--jh-s-3)' }}>
          <strong>After submit:</strong>{' '}
          {verdict.post_submit_title && <span>{verdict.post_submit_title} · </span>}
          <code style={{ fontSize: 11 }}>{verdict.post_submit_url}</code>
        </p>
      )}

      {verdict.post_submit_screenshot && (
        <>
          <div className="jh-section__title" style={{ marginBottom: 6 }}>Post-submit screenshot</div>
          <img
            src={`file://${verdict.post_submit_screenshot}`}
            className="jh-apply-screenshot"
            alt="The page JobHunt saw after clicking Submit"
          />
          <p className="jh-section__hint" style={{ marginTop: -6 }}>
            This is the page the site showed after the Submit click. Compare it to
            what a real "thank you" page looks like — if it matches, you're set.
            If not, sign in to the site directly and re-apply.
          </p>
        </>
      )}
    </div>
  );
}
