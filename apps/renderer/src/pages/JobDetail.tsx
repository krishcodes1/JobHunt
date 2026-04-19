import React, { useEffect, useState } from 'react';
import { api } from '../ipc';

export function JobDetail(props: { jobId: number; onBack: () => void }) {
  const [app, setApp] = useState<any>(null);
  useEffect(() => { api.application.getByJob(props.jobId).then(setApp); }, [props.jobId]);
  if (!app) return <div style={{ padding: 24 }}>Loading…</div>;
  return <div style={{ padding: 24 }}>
    <button onClick={props.onBack}>← Back</button>
    <h2>Tailored Resume</h2>
    <pre style={{ whiteSpace: 'pre-wrap', background: '#f7f7f7', padding: 16 }}>{app.tailored_md}</pre>
    <a href={`file://${app.tailored_pdf_path}`} target="_blank" rel="noreferrer">Open PDF</a>
  </div>;
}
