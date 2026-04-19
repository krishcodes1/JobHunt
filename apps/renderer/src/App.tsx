import React, { useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { ResumeEditor } from './pages/ResumeEditor';
import { JobDetail } from './pages/JobDetail';

type View = { name: 'dashboard' } | { name: 'resume' } | { name: 'job'; id: number };

export function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });
  return <div style={{ fontFamily: 'system-ui' }}>
    <nav style={{ padding: 12, borderBottom: '1px solid #eee', display: 'flex', gap: 16 }}>
      <strong>JobHunt</strong>
      <a href="#" onClick={e => { e.preventDefault(); setView({ name: 'dashboard' }); }}>Dashboard</a>
      <a href="#" onClick={e => { e.preventDefault(); setView({ name: 'resume' }); }}>Resume</a>
    </nav>
    {view.name === 'dashboard' && <Dashboard onOpenJob={id => setView({ name: 'job', id })} />}
    {view.name === 'resume' && <ResumeEditor />}
    {view.name === 'job' && <JobDetail jobId={view.id} onBack={() => setView({ name: 'dashboard' })} />}
  </div>;
}
