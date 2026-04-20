import React, { useMemo, useState } from 'react';
import { api } from '../ipc';
import { Icon } from './Icon';

interface FilledField { label: string; value: string; selector: string }
interface UnfilledField { label: string; selector: string; reason: string }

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

export function ReviewPanel({ application, onSubmitted }: Props) {
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ outcome?: string; error?: string } | null>(null);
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

  const alreadySubmitted = application.submitted_at !== null && application.submitted_at !== undefined;

  async function handleSubmit() {
    setSubmitting(true); setResult(null);
    try {
      const manual_fills = Object.entries(manual)
        .filter(([, v]) => v.trim().length > 0)
        .map(([selector, value]) => ({ selector, value }));
      const r = await api.application.submit(application.id, manual_fills);
      setResult({ outcome: r.outcome });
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

      {result?.outcome && (
        <div className="jh-banner jh-banner--info" style={{ marginTop: 'var(--jh-s-4)' }}>
          <Icon.Check /> <span>{result.outcome}</span>
        </div>
      )}
      {result?.error && (
        <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-4)' }}>
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span>{result.error}</span>
        </div>
      )}
      {alreadySubmitted && !result && application.outcome && (
        <div className="jh-banner jh-banner--info" style={{ marginTop: 'var(--jh-s-4)' }}>
          <Icon.Check /> <span>{application.outcome}</span>
        </div>
      )}
    </section>
  );
}
