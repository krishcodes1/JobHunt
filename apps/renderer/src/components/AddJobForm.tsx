import React, { useState } from 'react';
import { api } from '../ipc';

export function AddJobForm(props: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await api.job.apply(url); setUrl(''); props.onDone(); }
    catch (e: any) { setErr(e.message ?? String(e)); }
    finally { setBusy(false); }
  }

  return <form onSubmit={submit} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
    <input value={url} onChange={e => setUrl(e.target.value)}
      placeholder="Paste job URL" style={{ flex: 1, padding: 8 }} required />
    <button type="submit" disabled={busy}>{busy ? 'Applying…' : 'Apply'}</button>
    {err && <div style={{ color: 'red' }}>{err}</div>}
  </form>;
}
