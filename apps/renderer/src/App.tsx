import React, { useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { ResumeEditor } from './pages/ResumeEditor';
import { Profile } from './pages/Profile';
import { JobDetail } from './pages/JobDetail';

type View = { name: 'dashboard' } | { name: 'resume' } | { name: 'profile' } | { name: 'job'; id: number };

export function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });

  const navigate = (v: View) => (e?: React.MouseEvent) => {
    e?.preventDefault();
    setView(v);
  };

  return (
    <div className="jh-app">
      <nav className="jh-nav" aria-label="Primary">
        <div className="jh-nav__brand">JobHunt</div>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'dashboard' || view.name === 'job' ? 'page' : undefined}
          onClick={navigate({ name: 'dashboard' })}>
          Applications
        </a>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'resume' ? 'page' : undefined}
          onClick={navigate({ name: 'resume' })}>
          Resume
        </a>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'profile' ? 'page' : undefined}
          onClick={navigate({ name: 'profile' })}>
          Profile
        </a>
      </nav>
      <main>
        {view.name === 'dashboard' && (
          <Dashboard
            onOpenJob={id => setView({ name: 'job', id })}
            onGoResume={navigate({ name: 'resume' })}
          />
        )}
        {view.name === 'resume' && <ResumeEditor />}
        {view.name === 'profile' && <Profile />}
        {view.name === 'job' && (
          <JobDetail jobId={view.id} onBack={() => setView({ name: 'dashboard' })} />
        )}
      </main>
    </div>
  );
}
