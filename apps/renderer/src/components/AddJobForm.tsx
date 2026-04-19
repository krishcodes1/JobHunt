import React, { useState } from 'react';
import { api } from '../ipc';

export function AddJobForm(props: {
  onApplied: (jobId: number) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const res = await api.job.apply(url);
      setUrl('');
      props.onApplied(res.job_id);
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  const inputDisabled = busy || !!props.disabled;
  const buttonDisabled = inputDisabled || !url.trim();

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
          {busy ? 'Tailoring…' : 'Apply'}
        </button>
      </form>
      {busy ? (
        <p className="jh-form-hint">
          Extracting the job description, tailoring your resume, and rendering the PDF.
          This takes roughly 30 seconds.
        </p>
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
