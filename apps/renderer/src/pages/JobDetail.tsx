import React, { useEffect, useState } from 'react';
import { api } from '../ipc';

type LoadState = 'loading' | 'ready' | 'empty' | 'error';

export function JobDetail(props: { jobId: number; onBack: () => void }) {
  const [app, setApp] = useState<any>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setState('loading'); setErr(null);
    api.application.getByJob(props.jobId)
      .then(a => { setApp(a); setState(a ? 'ready' : 'empty'); })
      .catch(e => { setErr(e?.message ?? String(e)); setState('error'); });
  }, [props.jobId]);

  return <div style={{ padding: 24 }}>
    <button onClick={props.onBack}>← Back</button>
    {state === 'loading' && <div>Loading…</div>}
    {state === 'empty' && <div style={{ marginTop: 16, color: '#666' }}>No application yet for this job.</div>}
    {state === 'error' && <div style={{ marginTop: 16, color: 'red' }}>Error: {err}</div>}
    {state === 'ready' && <>
      <h2>Tailored Resume</h2>
      <pre style={{ whiteSpace: 'pre-wrap', background: '#f7f7f7', padding: 16 }}>{app.tailored_md}</pre>
      <a href={`file://${app.tailored_pdf_path}`} target="_blank" rel="noreferrer">Open PDF</a>
    </>}
  </div>;
}
