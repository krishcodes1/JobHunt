import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { ApplyProgress, ApplyStage } from './ApplyProgress';
import { Icon } from './Icon';

export function AddJobForm(props: {
  onApplied: (jobId: number) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stage, setStage] = useState<ApplyStage>('idle');
  const [progressMsg, setProgressMsg] = useState<string>('');

  // Subscribe to main-process apply progress events once on mount.
  // The form is disabled while `busy`, so there's never more than one apply
  // in flight from here — no need to filter by job_id.
  useEffect(() => {
    const off = api.apply.onProgress(ev => {
      // Auth-handler stages (needs_login / needs_signup / needs_code /
      // account_saved / authenticating) are owned by the App-level modal and
      // toast — keep the inline stepper on the 3-stage extract→tailor→fill→ready
      // happy path.
      if (
        ev.stage === 'needs_login' ||
        ev.stage === 'needs_signup' ||
        ev.stage === 'needs_code' ||
        ev.stage === 'account_saved' ||
        ev.stage === 'authenticating'
      ) return;
      setStage(ev.stage as ApplyStage);
      setProgressMsg(ev.message);
    });
    return () => { off?.(); };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setStage('queued');
    setProgressMsg('Queued…');
    try {
      const res = await api.job.apply(url);
      setUrl('');
      props.onApplied(res.job_id);
    } catch (e: any) {
      setErr(e?.message ?? String(e));
      setStage('failed');
    } finally {
      setBusy(false);
      // Keep the progress box visible briefly after completion to show "ready"
      setTimeout(() => setStage('idle'), 1200);
    }
  }

  const inputDisabled = busy;
  const buttonDisabled = busy || !!props.disabled || !url.trim();

  return (
    <>
      <form className="jh-add-job" onSubmit={submit}>
        <input
          className="jh-url-input"
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="https://boards.greenhouse.io/... or any job URL"
          disabled={inputDisabled}
          aria-label="Job URL"
          required
        />
        <button
          type="submit"
          className="jh-btn jh-btn--primary"
          disabled={buttonDisabled}
          title={props.disabled ? props.disabledReason : undefined}
        >
          {busy ? 'Applying…' : 'Apply'}
        </button>
      </form>

      {busy || stage === 'failed' ? (
        <ApplyProgress stage={stage} message={progressMsg} />
      ) : props.disabled && props.disabledReason ? (
        <p className="jh-form-hint">{props.disabledReason}</p>
      ) : (
        <p className="jh-form-hint">
          Works with Greenhouse, Lever, Ashby, LinkedIn, Workday, or company career pages.
        </p>
      )}

      {err && (
        <div className="jh-form-error" role="alert">
          <span className="jh-banner__body">{err}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setErr(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}
    </>
  );
}
