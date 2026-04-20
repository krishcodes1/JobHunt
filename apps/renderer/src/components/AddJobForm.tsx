import React, { useEffect, useRef, useState } from 'react';
import { api } from '../ipc';
import { ApplyProgress, ApplyStage } from './ApplyProgress';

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
  const currentJobId = useRef<number | null>(null);

  // Subscribe to main-process apply progress events once on mount
  useEffect(() => {
    const off = api.apply.onProgress(ev => {
      // Only reflect events for the job we initiated from this form
      if (currentJobId.current !== null && ev.job_id !== currentJobId.current) return;
      setStage(ev.stage as ApplyStage);
      setProgressMsg(ev.message);
    });
    return () => { off?.(); };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null); setStage('queued'); setProgressMsg('Queued…'); currentJobId.current = null;
    try {
      // Kick off apply — we'll learn the job_id from the server's first progress
      // event (emitted on job insert) and lock onto it.
      const applyPromise = api.job.apply(url);

      // Bridge: catch the first progress event so we can filter subsequent
      // ones by that job_id. We also race a tiny fallback in case no event
      // arrives (shouldn't happen).
      const firstId = await new Promise<number>((resolve) => {
        const off = api.apply.onProgress(ev => {
          currentJobId.current = ev.job_id;
          off?.();
          resolve(ev.job_id);
        });
        // Safety: if the Promise resolves before any event fires, don't hang
        applyPromise.then(r => { if (currentJobId.current === null) { currentJobId.current = r.job_id; off?.(); resolve(r.job_id); } }).catch(() => resolve(-1));
      });
      void firstId;

      const res = await applyPromise;
      setUrl('');
      props.onApplied(res.job_id);
    } catch (e: any) {
      setErr(e?.message ?? String(e));
      setStage('failed');
    } finally {
      setBusy(false);
      currentJobId.current = null;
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

      {err && <div className="jh-form-error" role="alert">{err}</div>}
    </>
  );
}
